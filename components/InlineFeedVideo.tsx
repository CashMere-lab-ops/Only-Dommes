'use client';

import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';

export default function InlineFeedVideo({
  src,
  poster,
  className = '',
  onDoubleTap,
}: {
  src: string;
  poster?: string | null;
  className?: string;
  onDoubleTap?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  const handleSurfaceClick = () => {
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
      onDoubleTap?.();
      return;
    }
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      void togglePlayback();
    }, 260);
  };

  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.5) {
          // Reset when the post leaves the active viewing area so it starts
          // from the beginning the next time someone scrolls back to it.
          if (!video.paused) video.pause();
          if (video.currentTime > 0) video.currentTime = 0;
        }
      },
      { threshold: [0, 0.5, 1] }
    );

    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => {
    if (clickTimer.current) clearTimeout(clickTimer.current);
  }, []);

  return (
    <div
      ref={containerRef}
      className={`relative bg-zinc-950 overflow-hidden ${className}`}
      onClick={handleSurfaceClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          void togglePlayback();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={playing ? 'Pause video' : 'Play video'}
    >
      <video
        ref={videoRef}
        src={src}
        poster={poster || undefined}
        controls={false}
        playsInline
        loop
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        className="block w-full max-h-[560px] aspect-[4/5] object-cover cursor-pointer"
      />
      {!playing && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full border border-white/25 bg-black/45 text-white shadow-xl backdrop-blur-sm">
            <Play size={27} fill="currentColor" strokeWidth={1.5} className="translate-x-[1px]" />
          </span>
        </div>
      )}
    </div>
  );
}
