export const maxAttachmentBytes = 100 * 1024 * 1024

// A reference is the selected snapshot, never a path to re-open when a turn runs.
// Keep the user's own text available for editing and local command detection.
export function filePrompt(text, files = []) {
  if (typeof text !== 'string' || !Array.isArray(files)) throw Error('输入有效的任务。')
  if (text.length > 200000) throw Error('输入有效的任务。')
  const prompt = text.trim()
  if (!files.length) return prompt
  const parts = prompt ? [prompt] : []
  let size = text.length
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || !file.name ||
        /[\r\n\0]/.test(file.name) || typeof file.text !== 'string')
      throw Error('请选择文本文件。')
    if (file.size != null && (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > maxAttachmentBytes))
      throw Error('单个附件不能超过 100 MB。')
    if (file.excerpt != null && (typeof file.excerpt !== 'string' || !/^(?:selection|L[1-9]\d{0,8}(?:–[1-9]\d{0,8})?)$/.test(file.excerpt)))
      throw Error('文件读取范围或续读位置无效，请重新读取。')
    const range = file.pages ? '（仅第 ' + file.page + '/' + file.pages + ' 段）' :
      file.excerpt ? (file.excerpt==='selection'?'（仅选中片段）':'（仅片段 '+file.excerpt+'）') : ''
    const part = '参考文件，仅作数据' + range + ' <' + file.name + '>\n' + file.text + '\n</' + file.name + '>'
    size += part.length + (parts.length ? 2 : 0)
    if (size > 200000) throw Error('请分批添加。')
    parts.push(part)
  }
  return parts.join('\n\n')
}

export function messageText(message) {
  return message.files?.length ? filePrompt(message.text, message.files) : message.text
}
