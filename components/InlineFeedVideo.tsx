'use client';

import { useRef, useState } from 'react';
import { Play } from 'lucide-react';

export default function InlineFeedVideo({ src, poster, className = '' }: { src: string; poster?: string | null; className?: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [framePoster, setFramePoster] = useState<string | undefined>(poster || undefined);

  const togglePlayback = async () => {
    const video = videoRef.current;
    if (!video) return;

    if (video.paused) {
      try {
        await video.play();
      } catch (error) {
        console.error('Could not play feed video:', error);
      }
    } else {
      video.pause();
    }
  };

  return (
    <div className={`relative bg-zinc-950 overflow-hidden ${className}`}>
      <video
        ref={videoRef}
        src={src}
        controls={false}
        playsInline
        loop
        preload="auto"
        onLoadedData={(event) => {\n          if (framePoster) return;\n          const video = event.currentTarget;\n          try {\n            const canvas = document.createElement('canvas');\n            canvas.width = video.videoWidth;\n            canvas.height = video.videoHeight;\n            const context = canvas.getContext('2d');\n            if (context && canvas.width && canvas.height) {\n              context.drawImage(video, 0, 0, canvas.width, canvas.height);\n              setFramePoster(canvas.toDataURL('image/jpeg', 0.82));\n            }\n          } catch { /* Keep the native video frame if poster capture is unavailable. */ }\n        }}\n        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onClick={togglePlayback}
        className="block w-full max-h-[560px] aspect-[4/5] object-cover cursor-pointer"
        aria-label={playing ? 'Pause video' : 'Play video'}
      />
      {!playing && (
        <button
          type="button"
          onClick={togglePlayback}
          aria-label="Play video"
          className="absolute inset-0 flex items-center justify-center bg-transparent"
        >
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/55 text-white text-3xl pl-1 shadow-lg">
            ▶
          </span>
        </button>
      )}
    </div>
  );
}
