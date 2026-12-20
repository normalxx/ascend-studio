using System;
using System.Windows.Forms;
using System.Drawing;
class TestWindow {
    [STAThread]
    static void Main() {
        var f=new Form{Text="Ascend Test "+System.Diagnostics.Process.GetCurrentProcess().Id,
            Size=new Size(450,360),StartPosition=FormStartPosition.Manual,Location=new Point(30,30)};
        var display=new TextBox{AccessibleName="Display",Width=300,ReadOnly=true,Left=20,Top=20};
        f.Controls.Add(display);
        int i=0;
        foreach(char c in "1234567890×=") {
            var b=new Button{Text=c.ToString(),Left=20+i%4*80,Top=60+i/4*60,Width=60,Height=46};
            b.Click+=(s,e)=>{
                if(b.Text=="=") {
                    var nums=display.Text.Split('×');
                    if(nums.Length==2)display.Text=(int.Parse(nums[0])*int.Parse(nums[1])).ToString();
                } else display.Text+=b.Text;
                if(display.Text=="2") foreach(Control ctrl in f.Controls) if(ctrl.Text=="7")ctrl.Left+=15;
            };
            f.Controls.Add(b);++i;
        }
        f.Controls.Add(new TextBox{AccessibleName="Memo",Width=170,Top=255,Left=20});
        f.Controls.Add(new CheckBox{Text="Reviewed",Left=230,Top=255});
        Application.Run(f);
    }
}
