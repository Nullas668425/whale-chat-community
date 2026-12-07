using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace WhaleChat
{
    internal sealed class VoiceClip
    {
        internal const int SamplesPerSecond = 16000;
        internal const int BytesPerSecond = SamplesPerSecond * 2;
        internal const int MaxSeconds = 60;

        internal readonly byte[] Wave;
        internal readonly int DurationMs;

        internal VoiceClip(byte[] pcm)
        {
            if (pcm.Length < BytesPerSecond / 2)
                throw new IOException("语音至少要录 0.5 秒。");

            DurationMs = pcm.Length * 1000 / BytesPerSecond;
            using (var output = new MemoryStream(pcm.Length + 44))
            using (var writer = new BinaryWriter(output))
            {
                writer.Write(Encoding.ASCII.GetBytes("RIFF"));
                writer.Write(36 + pcm.Length);
                writer.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
                writer.Write(16);
                writer.Write((short)1);
                writer.Write((short)1);
                writer.Write(SamplesPerSecond);
                writer.Write(BytesPerSecond);
                writer.Write((short)2);
                writer.Write((short)16);
                writer.Write(Encoding.ASCII.GetBytes("data"));
                writer.Write(pcm.Length);
                writer.Write(pcm);
                Wave = output.ToArray();
            }
        }
    }

    internal sealed class MicrophoneRecorder : IDisposable
    {
        [StructLayout(LayoutKind.Sequential, Pack = 2)]
        private struct WaveFormat
        {
            internal ushort Format, Channels;
            internal uint Frequency, ByteRate;
            internal ushort BlockAlign, BitsPerSample, ExtraSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WaveHeader
        {
            internal IntPtr Data;
            internal uint Capacity, Recorded;
            internal IntPtr User;
            internal uint Flags, Loops;
            internal IntPtr Next, Reserved;
        }

        private const int Capacity = VoiceClip.BytesPerSecond * VoiceClip.MaxSeconds;
        private static readonly UIntPtr DefaultInput = new UIntPtr(uint.MaxValue);
        private static readonly uint HeaderSize = (uint)Marshal.SizeOf(typeof(WaveHeader));
        private readonly Stopwatch elapsed = new Stopwatch();
        private IntPtr device, header, buffer;
        private bool prepared;

        internal MicrophoneRecorder()
        {
            var format = new WaveFormat
            {
                Format = 1, Channels = 1, Frequency = VoiceClip.SamplesPerSecond,
                ByteRate = VoiceClip.BytesPerSecond, BlockAlign = 2, BitsPerSample = 16
            };
            try
            {
                Check(waveInOpen(out device, DefaultInput, ref format, IntPtr.Zero, IntPtr.Zero, 0),
                    "无法使用麦克风。请确认已连接麦克风，并在 Windows 隐私设置中允许桌面应用访问。");
                buffer = Marshal.AllocHGlobal(Capacity);
                header = Marshal.AllocHGlobal((int)HeaderSize);
                Marshal.StructureToPtr(new WaveHeader { Data = buffer, Capacity = Capacity }, header, false);
                Check(waveInPrepareHeader(device, header, HeaderSize), "无法准备麦克风。");
                prepared = true;
                Check(waveInAddBuffer(device, header, HeaderSize), "无法准备录音缓冲区。");
                Check(waveInStart(device), "无法开始录音。");
                elapsed.Start();
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        internal TimeSpan Elapsed { get { return elapsed.Elapsed; } }

        internal VoiceClip Finish()
        {
            try
            {
                // Reset returns the last partial buffer with its actual recorded byte count.
                Check(waveInReset(device), "无法完成录音。");
                var recorded = (WaveHeader)Marshal.PtrToStructure(header, typeof(WaveHeader));
                var pcm = new byte[Math.Min((int)recorded.Recorded, Capacity) & ~1];
                Marshal.Copy(buffer, pcm, 0, pcm.Length);
                return new VoiceClip(pcm);
            }
            finally { Dispose(); }
        }

        public void Dispose()
        {
            elapsed.Stop();
            if (device != IntPtr.Zero)
            {
                waveInReset(device);
                if (prepared) waveInUnprepareHeader(device, header, HeaderSize);
                if (waveInClose(device) != 0) return;
                device = IntPtr.Zero;
            }
            if (header != IntPtr.Zero) Marshal.FreeHGlobal(header);
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            header = buffer = IntPtr.Zero;
        }

        private static void Check(uint error, string message)
        {
            if (error != 0) throw new IOException(message);
        }

        [DllImport("winmm.dll")]
        private static extern uint waveInOpen(out IntPtr device, UIntPtr identifier, ref WaveFormat format, IntPtr callback, IntPtr context, uint flags);
        [DllImport("winmm.dll")]
        private static extern uint waveInPrepareHeader(IntPtr device, IntPtr header, uint length);
        [DllImport("winmm.dll")]
        private static extern uint waveInAddBuffer(IntPtr device, IntPtr header, uint length);
        [DllImport("winmm.dll")]
        private static extern uint waveInStart(IntPtr device);
        [DllImport("winmm.dll")]
        private static extern uint waveInReset(IntPtr device);
        [DllImport("winmm.dll")]
        private static extern uint waveInUnprepareHeader(IntPtr device, IntPtr header, uint length);
        [DllImport("winmm.dll")]
        private static extern uint waveInClose(IntPtr device);
    }
}
