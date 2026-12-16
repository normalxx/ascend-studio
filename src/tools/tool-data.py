"""Read-only parsers for Studio's project MCP. Launched with the bundled isolated Python."""
import ast, csv, io, json, math, operator, sqlite3, sys, time, zipfile
from pathlib import Path
from xml.etree import ElementTree as ET
from html.parser import HTMLParser

req = json.load(sys.stdin.buffer)
op = req['name']
a = req['args']
path = Path(a.get('path', ''))
limit = a.get('limit', 30)
start = a.get('start', 1) - 1

def database():
    with sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True, timeout=1) as db:
        db.execute('PRAGMA query_only = ON')
        db.execute('PRAGMA trusted_schema = OFF')
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1024 * 1024)
        db.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, 8192)
        db.setlimit(sqlite3.SQLITE_LIMIT_COLUMN, 128)
        end = time.monotonic() + 3
        db.set_progress_handler(lambda: time.monotonic() > end, 1000)
        if op == 'sqlite_tables':
            return db.execute("SELECT name,type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name LIMIT 300").fetchall()
        if op == 'sqlite_schema':
            return db.execute("SELECT name,sql FROM sqlite_master WHERE tbl_name=? LIMIT 100",(a['table'],)).fetchall()
        def auth(code, name, func, *_):
            if code in (sqlite3.SQLITE_SELECT,sqlite3.SQLITE_READ,sqlite3.SQLITE_RECURSIVE):
                return sqlite3.SQLITE_OK
            if code == sqlite3.SQLITE_FUNCTION and (func or '').lower() not in ('load_extension','readfile','writefile','fts3_tokenizer'):
                return sqlite3.SQLITE_OK
            return sqlite3.SQLITE_DENY
        db.set_authorizer(auth)
        rows = db.execute(a['query'])
        data = []
        size = 0
        for row in rows:
            values = [f'<BLOB {len(v)} bytes>' if isinstance(v,bytes) else v for v in row]
            size += len(str(values))
            if size>65000:break
            data.append(values)
            if len(data)>=limit:break
        return dict(columns=[c[0] for c in rows.description],rows=data)

def archive():
    with zipfile.ZipFile(path) as z:
        if len(z.filelist)>5000:raise ValueError('压缩包条目过多')
        budget=24*1024*1024
        def read(n):
            nonlocal budget
            info=z.getinfo(n)
            budget-=info.file_size
            if budget<0 or info.compress_type not in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED):
                raise ValueError('仅支持 24 MiB 内的存储或 deflate 内容')
            return z.read(info)
        def xml(n):
            b=read(n)
            if b'<!' + b'DOCTYPE' in b.upper() or b'\0' in b:raise ValueError('仅支持无 DTD 的 UTF-8 文档')
            return ET.fromstring(b)
        if op=='zip_list':return [[f.filename,f.file_size] for f in z.filelist[start:start+limit]]
        if op=='zip_read':
            import re
            if re.search(r'(^|[\\/])(\.|id_rsa|id_ed25519)|\.(pem|key|pfx|p12)$',a['entry'],re.I):
                raise ValueError('隐藏或密钥条目不可读')
            return read(a['entry']).decode('utf-8-sig')[:32000]
        def paragraphs(root):
            return [''.join(t.text or '' for t in p.findall('.//{*}t')) for p in root.iterfind('.//{*}p')]
        if op=='docx_read':return paragraphs(xml('word/document.xml'))[start:start+limit]
        if op=='pptx_read':
            import re
            slides=sorted((int(m[1]),n) for n in z.namelist() if (m:=re.fullmatch(r'ppt/slides/slide(\d+)\.xml',n)))
            return [{'slide':i,'paragraphs':paragraphs(xml(n))} for i,n in slides[start:start+limit]]
        sheets=xml('xl/workbook.xml').findall('.//{*}sheet')
        if op=='xlsx_sheets':return [s.get('name') for s in sheets]
        target=sheets[a.get('sheet',1)-1]
        link=next(v for k,v in target.items() if k.endswith('}id'))
        filename=next(r.get('Target') for r in xml('xl/_rels/workbook.xml.rels') if r.get('Id')==link)
        strings=[]
        if 'xl/sharedStrings.xml' in z.namelist():
            strings=[''.join(t.text or '' for t in x.findall('.//{*}t')) for x in xml('xl/sharedStrings.xml')]
        rows=[]
        for row in xml(filename.lstrip('/') if filename.startswith('/') else 'xl/'+filename).iterfind('.//{*}row'):
            if int(row.get('r','1'))<=start:continue
            values={}
            for c in row:
                val=c.findtext('{*}v','')
                if c.get('t')=='s' and val:val=strings[int(val)]
                if c.get('t')=='inlineStr':val=''.join(c.itertext())
                values[c.get('r')]=val
            rows.append(values)
            if len(rows)>=limit:break
        return rows

class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links=[];self.text=[];self.hidden=0
    def handle_starttag(self,tag,attrs):
        if tag in ('script','style'): self.hidden+=1
        if tag=='a' and 'href' in dict(attrs): self.links.append(dict(attrs)['href'])
    def handle_endtag(self,tag):
        if tag in ('script','style'): self.hidden=max(0,self.hidden-1)
    def handle_data(self,text):
        if not self.hidden and text.strip():self.text.append(text.strip())

def main():
    if op.startswith('sqlite_'):return database()
    if op.startswith(('zip_','docx_','pptx_','xlsx_')):return archive()
    if op=='calculate':
        ops={ast.Add:operator.add,ast.Sub:operator.sub,ast.Mult:operator.mul,ast.Div:operator.truediv,
             ast.Mod:operator.mod,ast.FloorDiv:operator.floordiv}
        def number(n):
            if isinstance(n,ast.Constant) and type(n.value) in (int,float):return float(n.value)
            if isinstance(n,ast.UnaryOp) and isinstance(n.op,ast.USub):return -number(n.operand)
            if isinstance(n,ast.BinOp) and type(n.op) in ops:return ops[type(n.op)](number(n.left),number(n.right))
            if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id in ('sqrt','sin','cos','log','log10','ceil','floor') and len(n.args)==1 and not n.keywords:
                return getattr(math,n.func.id)(number(n.args[0]))
            raise ValueError('仅支持算术表达式和基本数学函数')
        return number(ast.parse(a['expression'],mode='eval').body)
    if op.startswith('csv_'):
        with path.open('r',encoding='utf-8-sig',newline='') as f:
            it=csv.DictReader(f,delimiter='\t' if path.suffix.lower()=='.tsv' else ',')
            if op=='csv_columns':return it.fieldnames
            if op=='csv_stats':
                count=blank=0
                total=0
                lo=hi=None
                for row in it:
                    try:v=float(row[a['column']])
                    except (ValueError,TypeError):blank+=1;continue
                    if not math.isfinite(v):blank+=1;continue
                    total+=v; count+=1
                    lo=min(lo,v) if lo is not None else v
                    hi=max(hi,v) if hi is not None else v
                return dict(count=count,skipped=blank,min=lo,max=hi,sum=total,mean=total/count if count else None)
            import itertools
            if op=='csv_filter':it=(r for r in it if a['value'] in (r[a['column']] or ''))
            return list(itertools.islice(it,start,start+limit))
    text=path.read_text('utf-8-sig')
    if op.startswith('html_'):
        page=Page()
        page.feed(text)
        return (page.links if op=='html_links' else page.text)[start:start+limit]
    if op=='toml_read':
        import tomllib
        return tomllib.loads(text)
    if op=='python_check':
        compile(text,'<source>','exec')
        return 'Python syntax OK'
    if op=='python_symbols':
        return [[n.lineno,n.name] for n in ast.walk(ast.parse(text)) if isinstance(n,(ast.ClassDef,ast.FunctionDef,ast.AsyncFunctionDef))][:300]
    raise ValueError('Unknown tool')

try:
    data=json.dumps(main(),ensure_ascii=False,default=str,allow_nan=False)
    sys.stdout.buffer.write(data[:65000].encode('utf8'))
except Exception as e:
    sys.stderr.buffer.write(str(e)[:350].encode('utf8'))
    sys.exit(1)
