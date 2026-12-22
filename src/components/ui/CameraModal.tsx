import React, { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Camera, RefreshCw, X, AlertTriangle, ImagePlus } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { compressImageToBase64 } from '../../utils/imageCompressor';

interface CameraModalProps {
  open: boolean;
  onCapture: (webpDataUrl: string) => void;
  onClose: () => void;
}

export const CameraModal: React.FC<CameraModalProps> = ({
  open,
  onCapture,
  onClose,
}) => {
  const { t } = usePreferences();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setReady(false);
  };

  useEffect(() => {
    if (!open) {
      stopStream();
      setError(null);
      return;
    }

    let cancelled = false;

    const startCamera = async () => {
      stopStream();
      setError(null);

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setError(t.catalog.cameraNotSupported);
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setReady(true);
      } catch {
        if (!cancelled) {
          setError(t.catalog.cameraPermissionDenied);
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, facingMode, t.catalog.cameraNotSupported, t.catalog.cameraPermissionDenied]);

  if (!open) return null;

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || !ready) return;

    const maxWidth = 600;
    let width = video.videoWidth || 640;
    let height = video.videoHeight || 480;

    if (width > maxWidth) {
      height = Math.round((height * maxWidth) / width);
      width = maxWidth;
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const webpTest = canvas.toDataURL('image/webp');
    const mimeType = webpTest.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
    const dataUrl = canvas.toDataURL(mimeType, 0.68);

    stopStream();
    onCapture(dataUrl);
    onClose();
  };

  const handleFallbackFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageToBase64(file, {
        maxDimension: 600,
        quality: 0.68,
      });
      onCapture(compressed);
      onClose();
    } catch {
      setError(t.common.error);
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-black text-white"
      role="dialog"
      aria-modal="true"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between px-4 py-3 bg-black/70">
        <h3 className="font-bold text-base flex items-center gap-2">
          <Camera className="w-5 h-5" />
          <span>{t.catalog.takePhoto}</span>
        </h3>
        <div className="flex items-center gap-2">
          {!error && (
            <button
              type="button"
              onClick={() =>
                setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
              }
              className="rounded-full bg-white/15 hover:bg-white/25 p-2 transition-colors"
              title={t.catalog.switchCamera}
              aria-label={t.catalog.switchCamera}
            >
              <RefreshCw className="w-5 h-5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            className="rounded-full bg-white/15 hover:bg-white/25 p-2 transition-colors"
            aria-label={t.common.close}
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Live Preview or Error Fallback */}
      <div className="flex-1 flex items-center justify-center relative overflow-hidden p-4">
        {error ? (
          <div className="max-w-sm rounded-2xl bg-slate-900 border border-slate-700 p-6 text-center space-y-4">
            <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
            <p className="text-sm text-slate-200">{error}</p>
            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 px-4 py-3 text-sm font-bold text-white"
            >
              <ImagePlus className="w-4 h-4" />
              <span>{t.catalog.openNativeCamera}</span>
            </button>
            <input
              ref={fallbackInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFallbackFile}
              className="hidden"
            />
          </div>
        ) : (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="max-h-full max-w-full rounded-xl object-contain bg-black"
          />
        )}
      </div>

      {/* Capture Controls */}
      <div className="px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] bg-black/80 flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={() => {
            stopStream();
            onClose();
          }}
          className="rounded-xl border border-white/25 px-5 py-3 text-sm font-semibold hover:bg-white/10"
        >
          {t.common.cancel}
        </button>

        {!error && (
          <button
            type="button"
            disabled={!ready}
            onClick={handleCapture}
            className="inline-flex items-center justify-center gap-2 rounded-full bg-white text-slate-900 hover:bg-slate-200 disabled:opacity-40 font-bold px-8 py-3.5 text-sm shadow-lg transition-colors"
          >
            <Camera className="w-5 h-5" />
            <span>{t.catalog.capturePhoto}</span>
          </button>
        )}
      </div>
    </div>
  );
};
