using System;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace WhaleChat
{
    internal sealed partial class MainWindow
    {
        private readonly DispatcherTimer voiceTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(200) };
        private MicrophoneRecorder recorder;
        private VoiceClip voiceDraft, pendingVoice;
        private string voiceError;
        private Border voiceComposer;
        private TextBlock voiceStatus;
        private Button voiceTool, voiceFinish, voicePreview, voiceSend, attachmentTool, stickerTool;

        private static Button ComposerTool(string glyph, string name)
        {
            var tool = MakeButton(glyph, false, 18);
            tool.FontFamily = new FontFamily("Segoe MDL2 Assets");
            tool.FontSize = 15.5;
            tool.Padding = new Thickness(0);
            tool.Width = 36;
            tool.MinHeight = 36;
            tool.Margin = new Thickness(0, 0, 6, 0);
            tool.Background = Brushes.Transparent;
            tool.BorderBrush = Brushes.Transparent;
            tool.Foreground = Paint("#9BCBF0");
            tool.ToolTip = name;
            AutomationProperties.SetName(tool, name);
            return tool;
        }

        private Border BuildVoiceComposer()
        {
            var details = new Grid();
            details.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            details.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            voiceStatus = Label("", 13, Navy, true, new Thickness(0, 0, 0, 8));
            AutomationProperties.SetLiveSetting(voiceStatus, AutomationLiveSetting.Polite);
            details.Children.Add(voiceStatus);

            var actions = new WrapPanel();
            voiceFinish = MakeButton("结束录音", false);
            voiceFinish.Click += (s, e) => { if (recorder != null) FinishVoiceRecording(); else StartVoiceRecording(); };
            voicePreview = MakeButton("试听", false);
            voicePreview.Click += (s, e) =>
            {
                if (voiceDraft == null) return;
                try { PlayAudio(voiceDraft.Wave, "audio/wav", "试听语音"); }
                catch (Exception error) { voiceStatus.Text = Reason(error, "暂时无法试听这段语音。"); }
            };
            voiceSend = MakeButton("发送语音", true);
            voiceSend.Click += async (s, e) => await SendVoiceDraftAsync();
            var cancel = MakeButton("取消", false);
            cancel.Click += (s, e) => { ClearVoiceComposer(); draft.Focus(); };
            foreach (var action in new[] { voiceFinish, voicePreview, voiceSend, cancel })
            {
                action.Margin = new Thickness(0, 0, 7, 0);
                actions.Children.Add(action);
            }
            Grid.SetRow(actions, 1);
            details.Children.Add(actions);

            return Card(details, SurfaceElevated, LineStrong, 12, new Thickness(12, 10, 12, 10));
        }

        private void StartVoiceRecording()
        {
            if (client == null || loadingConversation || sending || pendingId != null || recorder != null) return;
            stickerShelf.Visibility = Visibility.Collapsed;
            voiceError = null;
            try
            {
                recorder = new MicrophoneRecorder();
                voiceTimer.Start();
            }
            catch (Exception error) { voiceError = Reason(error, "暂时无法使用麦克风。"); }
            UpdateComposerActions();
            voiceFinish.Focus();
        }

        private void TickVoiceRecording()
        {
            if (recorder == null) { voiceTimer.Stop(); return; }
            if (recorder.Elapsed.TotalSeconds >= VoiceClip.MaxSeconds) FinishVoiceRecording();
            else UpdateVoiceClock();
        }

        private void UpdateVoiceClock()
        {
            voiceStatus.Text = "正在录音  " + recorder.Elapsed.ToString(@"mm\:ss") + " / 01:00";
        }

        private void FinishVoiceRecording()
        {
            if (recorder == null) return;
            voiceTimer.Stop();
            try { voiceDraft = recorder.Finish(); }
            catch (Exception error) { voiceError = Reason(error, "暂时无法完成录音。"); }
            finally { recorder = null; }
            UpdateComposerActions();
            if (voiceDraft != null) voicePreview.Focus();
            else voiceFinish.Focus();
        }

        private void ClearVoiceComposer()
        {
            voiceTimer.Stop();
            if (recorder != null) recorder.Dispose();
            recorder = null;
            voiceDraft = null;
            voiceError = null;
            UpdateComposerActions();
        }

        private async Task SendVoiceDraftAsync()
        {
            if (voiceDraft == null || pendingId != null || sending || loadingConversation) return;
            pendingId = Guid.NewGuid().ToString("N");
            pendingText = "";
            pendingVoice = voiceDraft;
            ClearVoiceComposer();
            draft.Focus();
            await SendAsync();
        }

        private void UpdateComposerActions()
        {
            if (voiceComposer == null) return;
            bool recording = recorder != null;
            bool preview = voiceDraft != null;
            bool showVoice = recording || preview || voiceError != null;
            voiceComposer.Visibility = showVoice ? Visibility.Visible : Visibility.Collapsed;
            voicePreview.Visibility = preview ? Visibility.Visible : Visibility.Collapsed;
            voiceSend.Visibility = voicePreview.Visibility;
            voiceFinish.Visibility = preview ? Visibility.Collapsed : Visibility.Visible;
            voiceFinish.Content = recording ? "结束录音" : "重新录音";
            voiceStatus.Foreground = recording || voiceError != null ? Alert : Navy;
            if (recording) UpdateVoiceClock();
            else if (preview) voiceStatus.Text = "语音草稿  " + VoiceDuration(voiceDraft.DurationMs);
            else voiceStatus.Text = voiceError ?? "";
            send.IsEnabled = client != null && !loadingConversation && !sending && !recording && !preview;
            voiceTool.IsEnabled = client != null && !loadingConversation && !sending && pendingId == null && !showVoice;
            draft.IsEnabled = stickerTool.IsEnabled = attachmentTool.IsEnabled = !loadingConversation;
        }

        private static string VoiceDuration(int durationMs)
        {
            return Math.Max(1, (durationMs + 999L) / 1000) + " 秒";
        }
    }
}
