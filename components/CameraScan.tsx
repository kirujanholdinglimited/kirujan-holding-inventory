"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type DetectedCode = {
  rawValue: string;
  format: string;
  boundingBox: { x: number; y: number; width: number; height: number };
};
type Detector = { detect: (source: HTMLVideoElement) => Promise<DetectedCode[]> };
type DetectorClass = {
  new (options?: { formats: string[] }): Detector;
  getSupportedFormats: () => Promise<string[]>;
};

// The striped barcodes a handheld scanner reads. QR codes are left out on purpose,
// because most packaging has one and it is never the code we want.
const WANTED_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "codabar"];
const CHECK_EVERY_MS = 120;

function cleanCode(code: DetectedCode) {
  // Drop invisible control characters some shipping labels contain.
  const text = code.rawValue.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  // Some phones report a 12-digit UPC as 13 digits with a 0 in front.
  return code.format === "ean_13" && /^0\d{12}$/.test(text) ? text.slice(1) : text;
}

/** The code closest to the middle of the picture, ignoring any outside the guide box. */
function pickCode(codes: DetectedCode[], width: number, height: number) {
  let best: { text: string; distance: number } | null = null;
  for (const code of codes) {
    const text = cleanCode(code);
    if (!text) continue;
    const dx = Math.abs(code.boundingBox.x + code.boundingBox.width / 2 - width / 2) / width;
    const dy = Math.abs(code.boundingBox.y + code.boundingBox.height / 2 - height / 2) / height;
    if (dy > 0.2) continue;
    const distance = Math.hypot(dx, dy);
    if (!best || distance < best.distance) best = { text, distance };
  }
  return best?.text ?? null;
}

/**
 * Sends a code to the page the way a handheld scanner does: as fast key presses
 * followed by Enter. The pages' existing scanner handling then does the rest.
 */
export function sendAsScanner(code: string) {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  for (const key of [...code, "Enter"]) {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  }
}

function cameraErrorMessage(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "Camera access is blocked. Allow the camera for this app in your phone's settings, then try again.";
  if (name === "NotFoundError") return "No camera was found on this device.";
  if (name === "NotReadableError") return "The camera is being used by another app. Close it and try again.";
  return "The camera could not be started. Please try again.";
}

function ScannerScreen({ title, onCode, onClose }: { title: string; onCode: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [torch, setTorch] = useState<"none" | "off" | "on">("none");

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let stream: MediaStream | null = null;

    const start = async () => {
      const DetectorApi = (window as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
      const supported = DetectorApi ? await DetectorApi.getSupportedFormats().catch(() => [] as string[]) : [];
      const formats = WANTED_FORMATS.filter((format) => supported.includes(format));
      if (!DetectorApi || formats.length === 0 || !navigator.mediaDevices?.getUserMedia) {
        if (!stopped) setError("Camera scanning is not available in this browser. Use Chrome on Android.");
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
      } catch (e) {
        if (!stopped) setError(cameraErrorMessage(e));
        return;
      }

      const video = videoRef.current;
      if (stopped || !video) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const track = stream.getVideoTracks()[0] ?? null;
      trackRef.current = track;
      const capabilities = (track?.getCapabilities?.() ?? {}) as unknown as { torch?: boolean };
      if (capabilities.torch) setTorch("off");

      video.srcObject = stream;
      await video.play().catch(() => undefined);
      if (stopped) return;
      setReady(true);

      const detector = new DetectorApi({ formats });
      let previous: string | null = null;

      const check = async () => {
        if (stopped) return;
        if (video.readyState >= 2 && video.videoWidth > 0) {
          const codes = await detector.detect(video).catch(() => [] as DetectedCode[]);
          if (stopped) return;
          const code = pickCode(codes, video.videoWidth, video.videoHeight);
          // Only accept a code read the same way twice running, to avoid misreads.
          if (code && code === previous) {
            stopped = true;
            navigator.vibrate?.(80);
            onCode(code);
            return;
          }
          previous = code;
        }
        timer = window.setTimeout(check, CHECK_EVERY_MS);
      };
      void check();
    };

    void start();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      trackRef.current = null;
    };
  }, [onCode]);

  // Don't leave the camera running when the app is put in the background.
  useEffect(() => {
    const onHide = () => {
      if (document.hidden) onClose();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [onClose]);

  const toggleTorch = async () => {
    const next = torch === "on" ? "off" : "on";
    try {
      await trackRef.current?.applyConstraints({ advanced: [{ torch: next === "on" } as unknown as MediaTrackConstraintSet] });
      setTorch(next);
    } catch {
      setTorch("none");
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex flex-col bg-black text-white"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-3 p-4">
        <div className="text-base font-semibold">{title}</div>
        <button type="button" onClick={onClose} className="h-11 rounded-xl border border-white/40 px-4 text-sm">
          Cancel
        </button>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="h-full w-full object-cover" />
        {error ? (
          <div className="absolute inset-0 flex items-center justify-center bg-black p-6 text-center text-sm">{error}</div>
        ) : (
          <div className="pointer-events-none absolute inset-x-6 top-1/2 h-40 -translate-y-1/2 rounded-2xl border-2 border-white/90">
            <div className="absolute inset-x-4 top-1/2 h-0.5 -translate-y-1/2 bg-red-500" />
          </div>
        )}
      </div>

      <div className="flex min-h-20 items-center justify-between gap-3 p-4">
        <div className="text-sm text-white/80">
          {error ? "" : ready ? "Line the barcode up inside the box." : "Starting camera…"}
        </div>
        {torch !== "none" ? (
          <button type="button" onClick={toggleTorch} className="h-11 shrink-0 rounded-xl border border-white/40 px-4 text-sm">
            {torch === "on" ? "Light off" : "Light on"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Phone-only button that opens the camera and hands back one scanned code. */
export default function CameraScan({
  onScan,
  title = "Scan barcode",
  label = "Scan",
  floating = false,
}: {
  onScan: (code: string) => void;
  title?: string;
  label?: string;
  floating?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const onScanRef = useRef(onScan);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const close = useCallback(() => setOpen(false), []);
  const handleCode = useCallback((code: string) => {
    setOpen(false);
    // Let the camera screen close before the page reacts to the code.
    window.setTimeout(() => onScanRef.current(code), 0);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={[
          "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-neutral-900 text-sm text-white md:hidden",
          floating ? "fixed bottom-4 right-4 z-30 h-14 px-5 shadow-lg" : "h-11 px-4",
        ].join(" ")}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M1 5V2h3M14 2h3v3M17 13v3h-3M4 16H1v-3M5 6v6M8 6v6M10.5 6v6M13 6v6" />
        </svg>
        {label}
      </button>
      {open ? createPortal(<ScannerScreen title={title} onCode={handleCode} onClose={close} />, document.body) : null}
    </>
  );
}
