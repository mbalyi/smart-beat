import { useEffect, useId, useState } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AUDIO_BUFFER_SIZES,
  storeAudioBufferSize,
  storeAudioOutput,
  useAudioBufferSize,
  useAudioOutput,
  type AudioBufferSize,
} from "@/lib/audio/output";
import { errorText } from "@/lib/errors";
import { listEngineOutputDevices, setEngineDeviceConfig } from "@/lib/tauri";

const SYSTEM_DEFAULT = "system-default";
const AUTO_BUFFER = "auto";

function bufferLabel(frames: AudioBufferSize): string {
  const ms = ((frames / 48_000) * 1000).toFixed(1);
  return `${frames} samples (~${ms} ms)`;
}

/** Output device and I/O buffer size for the native audio engine (desktop app only). */
export function AudioOutputSetting() {
  const outputLabelId = useId();
  const outputDescId = useId();
  const bufferLabelId = useId();
  const bufferDescId = useId();

  const chosenOutput = useAudioOutput();
  const chosenBuffer = useAudioBufferSize();
  const [devices, setDevices] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      listEngineOutputDevices().then(
        (list) => active && setDevices(list),
        (e: unknown) => {
          if (!active) return;
          setDevices([]);
          setError(errorText(e));
        },
      );
    };
    load();
    const media = navigator.mediaDevices;
    media?.addEventListener?.("devicechange", load);
    return () => {
      active = false;
      media?.removeEventListener?.("devicechange", load);
    };
  }, []);

  const apply = async (nextOutput: string | null, nextBuffer: AudioBufferSize | null) => {
    setError(null);
    const prevOutput = chosenOutput;
    const prevBuffer = chosenBuffer;
    storeAudioOutput(nextOutput);
    storeAudioBufferSize(nextBuffer);
    try {
      await setEngineDeviceConfig({ outputDevice: nextOutput, bufferFrames: nextBuffer });
    } catch (e) {
      storeAudioOutput(prevOutput);
      storeAudioBufferSize(prevBuffer);
      setError(errorText(e));
    }
  };

  const missing = chosenOutput && devices && !devices.includes(chosenOutput) ? chosenOutput : null;
  const options = devices ? (missing ? [...devices, missing] : devices) : [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <span id={outputLabelId} className="font-medium">
            Output
          </span>
          <Select
            value={chosenOutput ?? SYSTEM_DEFAULT}
            onValueChange={(v) => void apply(v === SYSTEM_DEFAULT ? null : v, chosenBuffer)}
          >
            <SelectTrigger
              aria-labelledby={outputLabelId}
              aria-describedby={outputDescId}
              className="w-64 max-w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SYSTEM_DEFAULT}>System default</SelectItem>
              {options.map((name) => (
                <SelectItem key={name} value={name}>
                  {name === missing ? `${name} (not connected)` : name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p id={outputDescId} className="text-sm text-muted-foreground">
          Where effects playback and the monitor track play. Choose your audio interface for the
          lowest delay (avoid Bluetooth when monitoring live).
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <span id={bufferLabelId} className="font-medium">
            Buffer size
          </span>
          <Select
            value={chosenBuffer === null ? AUTO_BUFFER : String(chosenBuffer)}
            onValueChange={(v) =>
              void apply(chosenOutput, v === AUTO_BUFFER ? null : (Number(v) as AudioBufferSize))
            }
          >
            <SelectTrigger
              aria-labelledby={bufferLabelId}
              aria-describedby={bufferDescId}
              className="w-64 max-w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={AUTO_BUFFER}>Auto (128 while monitoring)</SelectItem>
              {AUDIO_BUFFER_SIZES.map((frames) => (
                <SelectItem key={frames} value={String(frames)}>
                  {bufferLabel(frames)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p id={bufferDescId} className="text-sm text-muted-foreground">
          Smaller buffers lower monitor delay; raise it if you hear clicks or crackles.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
