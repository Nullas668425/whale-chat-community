package cn.whalechat.community;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.SystemClock;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

final class VoiceRecording {
    private static final int SAMPLE_RATE = 16000;
    private static final int WAV_HEADER_BYTES = 44;
    private static final int MIN_SAMPLES = SAMPLE_RATE / 2;
    private static final int MAX_SAMPLES = SAMPLE_RATE * 60;
    private static final int BYTES_PER_SAMPLE = 2;
    private volatile int sampleCount;
    private volatile boolean stopRequested;
    private volatile boolean cancelled;

    static final class Clip {
        final byte[] wav;
        final int durationMs;

        Clip(byte[] wav, int durationMs) {
            this.wav = wav;
            this.durationMs = durationMs;
        }
    }

    int durationMs() {
        return sampleCount * 1000 / SAMPLE_RATE;
    }

    boolean windingDown() {
        return stopRequested || sampleCount == MAX_SAMPLES;
    }

    void stop() {
        stopRequested = true;
    }

    void cancel() {
        cancelled = true;
    }

    Clip capture() throws IOException {
        if (cancelled) return null;
        int minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT);
        if (minimum <= 0) throw new IOException("麦克风不支持当前录音格式。");
        short[] input = new short[SAMPLE_RATE / 50];
        byte[] output = new byte[WAV_HEADER_BYTES + MAX_SAMPLES * BYTES_PER_SAMPLE];
        AudioRecord microphone = new AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                Math.max(minimum, input.length * BYTES_PER_SAMPLE * 4));
        try {
            if (cancelled) return null;
            if (microphone.getState() != AudioRecord.STATE_INITIALIZED) {
                throw new IOException("无法打开麦克风，请检查麦克风设置。");
            }
            microphone.startRecording();
            if (microphone.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                throw new IOException("无法开始录音，请检查麦克风是否可用。");
            }
            long lastInput = SystemClock.elapsedRealtime();
            while (!cancelled && !stopRequested && sampleCount < MAX_SAMPLES) {
                int read = microphone.read(input, 0, Math.min(input.length, MAX_SAMPLES - sampleCount),
                        AudioRecord.READ_NON_BLOCKING);
                if (read < 0) throw new IOException("录音已中断，请重新录制。");
                if (read == 0) {
                    if (SystemClock.elapsedRealtime() - lastInput > 3000) {
                        throw new IOException("麦克风未返回声音，请检查系统的麦克风设置。");
                    }
                    SystemClock.sleep(12);
                    continue;
                }
                lastInput = SystemClock.elapsedRealtime();
                int offset = WAV_HEADER_BYTES + sampleCount * BYTES_PER_SAMPLE;
                for (int index = 0; index < read; index++) {
                    short sample = input[index];
                    output[offset++] = (byte) sample;
                    output[offset++] = (byte) (sample >> 8);
                }
                sampleCount += read;
            }
        } finally {
            microphone.release();
        }
        if (cancelled) return null;
        if (sampleCount < MIN_SAMPLES) throw new IOException("语音太短，请录制至少半秒。");
        int audioBytes = sampleCount * BYTES_PER_SAMPLE;
        ByteBuffer.wrap(output).order(ByteOrder.LITTLE_ENDIAN)
                .put(new byte[]{'R', 'I', 'F', 'F'}).putInt(audioBytes + 36)
                .put(new byte[]{'W', 'A', 'V', 'E', 'f', 'm', 't', ' '}).putInt(16)
                .putShort((short) 1).putShort((short) 1)
                .putInt(SAMPLE_RATE).putInt(SAMPLE_RATE * BYTES_PER_SAMPLE)
                .putShort((short) BYTES_PER_SAMPLE).putShort((short) 16)
                .put(new byte[]{'d', 'a', 't', 'a'}).putInt(audioBytes);
        return new Clip(Arrays.copyOf(output, WAV_HEADER_BYTES + audioBytes), durationMs());
    }
}
