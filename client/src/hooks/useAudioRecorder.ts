import { useRef, useState, useCallback, useEffect } from 'react';
import { AUDIO_REQUIREMENTS } from '@/types/voicepack';

const MAX_DURATION = AUDIO_REQUIREMENTS.recordingLimitSec;

interface UseAudioRecorderReturn {
  isRecording: boolean;
  isPreparing: boolean;
  stream: MediaStream | null;
  audioBlob: Blob | null;
  audioUrl: string | null;
  duration: number;
  elapsed: number;
  prepare: () => Promise<MediaStream | null>;
  startRecording: (existingStream?: MediaStream) => Promise<void>;
  stopRecording: () => void;
  clearRecording: () => void;
  error: string | null;
}

export function useAudioRecorder(): UseAudioRecorderReturn {
  const [isRecording, setIsRecording] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startTimeRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMountedRef = useRef(true);

  const stopRecording = useCallback(() => {
    setIsRecording(false);
  }, []);

  // Unmount cleanup: stop active recorder, release mic stream tracks, clear timer, revoke audio URL
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        try {
          recorder.stop();
        } catch {
          // Recorder may already be inactive
        }
      }
      mediaRecorderRef.current = null;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    };
  }, []);

  // Live timer tick while recording, and auto-stop at max duration
  useEffect(() => {
    if (isRecording) {
      timerRef.current = setInterval(() => {
        const now = (Date.now() - startTimeRef.current) / 1000;
        setElapsed(now);
        if (now >= MAX_DURATION) {
          setIsRecording(false);
        }
      }, 50);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [isRecording]);

  // Actually stop the MediaRecorder when isRecording becomes false
  useEffect(() => {
    if (!isRecording && mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }, [isRecording]);

  const prepare = useCallback(async () => {
    setError(null);
    setIsPreparing(true);
    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: 44100,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      if (!isMountedRef.current) {
        mediaStream.getTracks().forEach((t) => t.stop());
        return null;
      }
      if (streamRef.current && streamRef.current !== mediaStream) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      streamRef.current = mediaStream;
      setStream(mediaStream);
      return mediaStream;
    } catch (err) {
      if (isMountedRef.current) {
        const msg = err instanceof Error ? err.message : 'Failed to access microphone.';
        setError(msg);
      }
      return null;
    } finally {
      if (isMountedRef.current) {
        setIsPreparing(false);
      }
    }
  }, []);

  const startRecording = useCallback(async (existingStream?: MediaStream) => {
    try {
      setError(null);
      setElapsed(0);

      let mediaStream = existingStream || streamRef.current;

      if (!mediaStream) {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            sampleRate: 44100,
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
          },
        });
        if (!isMountedRef.current) {
          mediaStream.getTracks().forEach((t) => t.stop());
          return;
        }
      }

      if (streamRef.current && streamRef.current !== mediaStream) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      streamRef.current = mediaStream;

      const recorder = new MediaRecorder(mediaStream, {
        mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm',
      });

      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        // Stop all tracks to release the microphone
        mediaStream?.getTracks().forEach((t) => t.stop());
        if (streamRef.current === mediaStream) {
          streamRef.current = null;
        }
        mediaRecorderRef.current = null;

        if (!isMountedRef.current) return;

        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        if (audioUrlRef.current) {
          URL.revokeObjectURL(audioUrlRef.current);
        }
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;

        setAudioBlob(blob);
        setAudioUrl(url);
        setDuration(Math.min((Date.now() - startTimeRef.current) / 1000, MAX_DURATION));
        setStream(null);
      };

      recorder.start();
      startTimeRef.current = Date.now();
      mediaRecorderRef.current = recorder;
      setStream(mediaStream);
      setIsRecording(true);
    } catch (err) {
      if (isMountedRef.current) {
        setError(
          err instanceof Error
            ? err.message
            : 'Failed to access microphone. Please allow microphone access.'
        );
      }
    }
  }, []);

  const clearRecording = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setAudioBlob(null);
    setAudioUrl(null);
    setDuration(0);
    setElapsed(0);
  }, []);

  return {
    isRecording,
    isPreparing,
    stream,
    audioBlob,
    audioUrl,
    duration,
    elapsed,
    prepare,
    startRecording,
    stopRecording,
    clearRecording,
    error,
  };
}
