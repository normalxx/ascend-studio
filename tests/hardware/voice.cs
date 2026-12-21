// Same SAPI recognizer as the desktop assistant. The production bridge does
// not expose audio-file injection. This standalone test never opens a mic.
using System;
using System.IO;
using System.Linq;
using System.Speech.Synthesis;
using System.Threading;

partial class Bridge {
    public static void WaveTest() {
        using(var input=new MemoryStream())
        using(var synth=new SpeechSynthesizer()) {
            var voice=synth.GetInstalledVoices().First(v=>v.Enabled&&v.VoiceInfo.Culture.Name=="zh-CN");
            synth.SelectVoice(voice.VoiceInfo.Name);
            synth.SetOutputToWaveStream(input);
            var script=new PromptBuilder(new System.Globalization.CultureInfo("zh-CN"));
            foreach(var phrase in new[]{"点击红点","点击蓝点","停止"}) {
                script.AppendText(phrase);
                script.AppendBreak(TimeSpan.FromMilliseconds(1500));
            }
            synth.Speak(script);
            synth.SetOutputToNull();
            input.Position=0;
            var output=Console.Out;
            var log=new StringWriter();
            Console.SetOut(TextWriter.Synchronized(log));
            try {
                Listen("zh-CN",input);
                for(int t=0;t<300;t++){
                    lock(Bridge.output)if(log.ToString().Contains("voiceEnd"))break;
                    Thread.Sleep(50);
                }
            } finally { Silence(); Console.SetOut(output); }
            var result=log.ToString();
            Console.WriteLine(result);
            if(!result.Contains("phrase")||!result.Contains("红点")||!result.Contains("蓝点")||!result.Contains("停止")||!result.Contains("voiceEnd"))
                throw new Exception("Speech round trip did not preserve the requested target");
        }
    }
}
class VoiceTest {
    static int Main() {
        Console.OutputEncoding=System.Text.Encoding.UTF8;
        try {Bridge.WaveTest();return 0;}
        catch(Exception e){Console.WriteLine(e.Message);return 1;}
    }
}
