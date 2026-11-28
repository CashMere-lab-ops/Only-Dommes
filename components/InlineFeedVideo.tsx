'use client';

import { useRef, useState } from 'react';

export default function InlineFeedVideo({ src, className = '' }: { src: string; className?: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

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
    <div className={`relative bg-black overflow-hidden ${className}`}>
      <video
        ref={videoRef}
        src={src}
        controls={false}
        playsInline
        loop
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onClick={togglePlayback}
        className="block w-full max-h-[420px] object-contain cursor-pointer"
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
