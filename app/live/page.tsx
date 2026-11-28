'use client';

import { useEffect, useRef, useState, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Radio,
  Loader2,
  Users,
  Video,
  X,
  ImagePlus,
  ZoomIn,
  ZoomOut,
  Check,
} from 'lucide-react';
import Sidebar from '../../components/Sidebar';
import AuthGuard from '../../components/AuthGuard';
import { createClient } from '../../lib/supabase';

type LiveCard = {
  id: string;
  title: string;
  status: string;
  viewer_count?: number;
  tip_goal_gbp?: number;
  tip_raised_gbp?: number;
  thumbnail_url?: string | null;
  creator?: {
    username?: string;
    display_name?: string | null;
    avatar_url?: string | null;
  } | null;
};

const OUT_W = 1280;
const OUT_H = 720; // 16:9 card cover

/**
 * Export a 16:9 JPEG from an image + pan/zoom framing.
 * scale = how much the image is zoomed (1 = cover the frame tightly).
 * offsetX/Y = normalised pan of the image centre (-1..1-ish).
 */
async function exportCroppedCover(
  file: File,
  zoom: number,
  offsetX: number,
  offsetY: number
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const imgW = bitmap.width;
  const imgH = bitmap.height;

  // Base scale so image covers 16:9 (object-cover)
  const coverScale = Math.max(OUT_W / imgW, OUT_H / imgH);
  const scale = coverScale * Math.max(1, Math.min(3, zoom));

  const drawW = imgW * scale;
  const drawH = imgH * scale;

  // Max pan so edges stay covered
  const maxPanX = Math.max(0, (drawW - OUT_W) / 2);
  const maxPanY = Math.max(0, (drawH - OUT_H) / 2);
  const panX = Math.max(-1, Math.min(1, offsetX)) * maxPanX;
  const panY = Math.max(-1, Math.min(1, offsetY)) * maxPanY;

  const dx = (OUT_W - drawW) / 2 + panX;
  const dy = (OUT_H - drawH) / 2 + panY;

  const canvas = document.createElement('canvas');
  canvas.width = OUT_W;
  canvas.height = OUT_H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, OUT_W, OUT_H);
  ctx.drawImage(bitmap, dx, dy, drawW, drawH);
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Could not process image'))),
      'image/jpeg',
      0.85
    );
  });
}

function LiveIndexInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const cropDrag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(
    null
  );

  const [loading, setLoading] = useState(true);
  const [streams, setStreams] = useState<LiveCard[]>([]);
  const [error, setError] = useState('');
  const [isCreator, setIsCreator] = useState(false);
  const [creatorIdentityApproved, setCreatorIdentityApproved] = useState(false);
  const [identityCheckComplete, setIdentityCheckComplete] = useState(false);
  const [goingLive, setGoingLive] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const [liveTitle, setLiveTitle] = useState('');
  const [tipGoal, setTipGoal] = useState('');
  const [thumbFile, setThumbFile] = useState<File | null>(null);
  const [thumbPreview, setThumbPreview] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);

  // Crop framing
  const [showCrop, setShowCrop] = useState(false);
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [cropZoom, setCropZoom] = useState(1);
  const [cropOffset, setCropOffset] = useState({ x: 0, y: 0 });
  const [pendingFile, setPendingFile] = useState<File | null>(null);

  useEffect(() => {
    const go = searchParams.get('goLive') || searchParams.get('golive');
    if (go === '1' || go === 'true') {
      setShowSetup(true);
      // Clean URL without losing path
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', '/live');
      }
    }
  }, [searchParams]);

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      setUserId(user.id);
      const { data } = await supabase
        .from('profiles')
        .select('account_type, display_name, username, avatar_url')
        .eq('id', user.id)
        .single();
      const creator = data?.account_type === 'creator';
      setIsCreator(creator);
      if (data?.display_name || data?.username) {
        setLiveTitle(`${data.display_name || data.username} is live`);
      }
      if (creator) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session?.access_token) throw new Error('Login required');
          const response = await fetch('/api/xident/status', {
            headers: { Authorization: `Bearer ${"}session.access_token${"}` },
            cache: 'no-store',
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(result.error || 'Could not check identity status');
          setCreatorIdentityApproved(result.verification?.status === 'approved');
        } catch {
          setCreatorIdentityApproved(false);
        } finally {
          setIdentityCheckComplete(true);
        }
      } else {
        setIdentityCheckComplete(true);
      }
    })();
  }, []);

  const clearThumb = () => {
    if (thumbPreview && thumbPreview.startsWith('blob:')) {
      URL.revokeObjectURL(thumbPreview);
    }
    setThumbFile(null);
    setThumbPreview(null);
  };

  const onPickThumb = (file: File | null) => {
    if (!file) {
      clearThumb();
      return;
    }
    if (!file.type.startsWith('image/')) {
      setError('Thumbnail must be an image');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError('Thumbnail max 8MB');
      return;
    }
    setError('');
    if (cropSrc && cropSrc.startsWith('blob:')) {
      URL.revokeObjectURL(cropSrc);
    }
    const url = URL.createObjectURL(file);
    setPendingFile(file);
    setCropSrc(url);
    setCropZoom(1);
    setCropOffset({ x: 0, y: 0 });
    setShowCrop(true);
  };

  const applyCrop = async () => {
    if (!pendingFile) return;
    try {
      const blob = await exportCroppedCover(
        pendingFile,
        cropZoom,
        cropOffset.x,
        cropOffset.y
      );
      const file = new File([blob], 'live-cover.jpg', { type: 'image/jpeg' });
      if (thumbPreview && thumbPreview.startsWith('blob:')) {
        URL.revokeObjectURL(thumbPreview);
      }
      const preview = URL.createObjectURL(blob);
      setThumbFile(file);
      setThumbPreview(preview);
      setShowCrop(false);
      if (cropSrc && cropSrc.startsWith('blob:')) {
        URL.revokeObjectURL(cropSrc);
      }
      setCropSrc(null);
      setPendingFile(null);
    } catch {
      setError('Could not crop image — try another photo');
    }
  };

  const cancelCrop = () => {
    setShowCrop(false);
    if (cropSrc && cropSrc.startsWith('blob:')) {
      URL.revokeObjectURL(cropSrc);
    }
    setCropSrc(null);
    setPendingFile(null);
  };

  const onCropPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    cropDrag.current = {
      x: e.clientX,
      y: e.clientY,
      ox: cropOffset.x,
      oy: cropOffset.y,
    };
  };
  const onCropPointerMove = (e: React.PointerEvent) => {
    if (!cropDrag.current) return;
    const dx = (e.clientX - cropDrag.current.x) / 120;
    const dy = (e.clientY - cropDrag.current.y) / 120;
    setCropOffset({
      x: Math.max(-1, Math.min(1, cropDrag.current.ox + dx)),
      y: Math.max(-1, Math.min(1, cropDrag.current.oy + dy)),
    });
  };
  const onCropPointerUp = () => {
    cropDrag.current = null;
  };

  const goLive = async () => {
    const title = liveTitle.trim() || 'Live now';
    if (title.length < 2) {
      setError('Add a title for your live');
      return;
    }
    if (!thumbFile) {
      setError('Add a cover image before going live');
      return;
    }
    setGoingLive(true);
    setError('');
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token || !userId) {
        throw new Error('Please log in again');
      }

      // Already cropped + compressed to 1280×720
      const form = new FormData();
      form.append('file', thumbFile);
      const upRes = await fetch('/api/live/upload-thumb', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
        body: form,
      });
      const upData = await upRes.json().catch(() => ({}));
      if (!upRes.ok) {
        throw new Error(upData.error || 'Thumbnail upload failed');
      }
      const thumbnailUrl = upData.url as string;
      if (!thumbnailUrl) {
        throw new Error('Thumbnail upload failed');
      }

      const res = await fetch('/api/live/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          title,
          tip_goal_gbp: tipGoal ? Number(tipGoal) : 0,
          thumbnail_url: thumbnailUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not go live');
      setShowSetup(false);
      router.push(data.watchPath || `/live/${data.stream?.id}`);
    } catch (e: any) {
      setError(e.message || 'Failed');
      setGoingLive(false);
    }
  };

  const load = async () => {
    try {
      const res = await fetch('/api/live/active');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load lives');
      setStreams(data.streams || []);
    } catch (e: any) {
      setError(e.message || 'Failed to load');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);

  return (
    <AuthGuard>
      <div className="min-h-screen bg-zinc-950 text-white flex">
        <Sidebar />
        <main className="flex-1 overflow-y-auto pb-24 lg:pb-10">
          <div className="p-4 lg:p-8 max-w-6xl mx-auto">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
              <div>
                <h1 className="text-2xl lg:text-3xl font-bold flex items-center gap-3">
                  <Radio className="text-pink-500" size={28} />
                  Live
                </h1>
                <p className="text-zinc-500 text-sm mt-1">
                  Creators broadcasting right now
                </p>
              </div>
              {isCreator && (
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setShowSetup(true);
                  }}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-pink-600 to-rose-500 hover:opacity-90 font-semibold text-sm transition min-h-[48px]"
                >
                  <Video size={18} />
                  Go live
                </button>
              )}
            </div>

            {error && !showSetup && (
              <div className="mb-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-sm px-4 py-3">
                {error}
              </div>
            )}

            {loading ? (
              <div className="flex justify-center py-20">
                <Loader2 className="animate-spin text-pink-500" size={28} />
              </div>
            ) : streams.length === 0 ? (
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-12 text-center">
                <Radio className="mx-auto text-zinc-600 mb-3" size={36} />
                <p className="text-zinc-200 font-medium text-lg">No one is live</p>
                <p className="text-sm text-zinc-500 mt-2">
                  When creators go live, they’ll show up here.
                </p>
                {isCreator && (
                  <button
                    type="button"
                    onClick={() => setShowSetup(true)}
                    className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-pink-600 hover:bg-pink-500 text-sm font-semibold"
                  >
                    <Video size={16} /> Be the first
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {streams.map((s) => {
                  const name =
                    s.creator?.display_name ||
                    (s.creator?.username
                      ? `@${s.creator.username}`
                      : 'Creator');
                  const cover =
                    s.thumbnail_url || s.creator?.avatar_url || null;
                  return (
                    <Link
                      key={s.id}
                      href={`/live/${s.id}`}
                      className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden hover:border-pink-500/40 transition group active:scale-[0.99]"
                    >
                      <div className="aspect-video bg-zinc-800 relative">
                        {cover ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={cover}
                            alt=""
                            className="w-full h-full object-cover group-hover:scale-[1.02] transition duration-300"
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-br from-zinc-800 via-zinc-900 to-pink-950/30 flex items-center justify-center">
                            <Radio className="text-zinc-600" size={40} />
                          </div>
                        )}
                        <span className="absolute top-3 left-3 bg-red-600 text-xs font-bold px-2.5 py-1 rounded-full flex items-center gap-1.5 shadow-lg">
                          <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                          LIVE
                        </span>
                        <span className="absolute bottom-3 right-3 text-[11px] bg-black/70 px-2 py-0.5 rounded-full flex items-center gap-1">
                          <Users size={12} />
                          {s.viewer_count || 0}
                        </span>
                      </div>
                      <div className="p-4">
                        <p className="font-semibold truncate group-hover:text-pink-300 transition">
                          {s.title}
                        </p>
                        <div className="flex items-center gap-2 mt-2">
                          {s.creator?.avatar_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={s.creator.avatar_url}
                              alt=""
                              className="w-6 h-6 rounded-full object-cover"
                            />
                          ) : (
                            <div className="w-6 h-6 rounded-full bg-zinc-700" />
                          )}
                          <span className="text-sm text-zinc-400 truncate">
                            {name}
                          </span>
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </main>

        {/* Go live setup modal */}
        {showSetup && (
          <div className="fixed inset-0 z-[200] bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div
              className="w-full sm:max-w-md bg-zinc-900 border border-zinc-800 rounded-t-3xl sm:rounded-3xl overflow-hidden"
              style={{
                paddingBottom: 'max(1rem, env(safe-area-inset-bottom))',
              }}
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
                <h2 className="text-lg font-semibold flex items-center gap-2">
                  <Video className="text-pink-500" size={20} /> Go live
                </h2>
                <button
                  type="button"
                  onClick={() => !goingLive && setShowSetup(false)}
                  className="w-10 h-10 rounded-full bg-zinc-800 flex items-center justify-center text-zinc-400"
                >
                  <X size={20} />
                </button>
              </div>
              <div className="px-5 py-5 space-y-4 max-h-[80vh] overflow-y-auto">
                <div>
                  <label className="text-sm text-zinc-300 mb-1.5 flex items-center gap-2">
                    Cover image
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-pink-400 bg-pink-500/15 border border-pink-500/30 px-1.5 py-0.5 rounded">
                      Required
                    </span>
                  </label>
                  <p className="text-[11px] text-zinc-500 mb-2">
                    Drag to frame · zoom · we save a clean 16:9 cover for the
                    homepage and Live page.
                  </p>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) =>
                      onPickThumb(e.target.files?.[0] || null)
                    }
                  />
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className={`w-full aspect-video rounded-2xl border border-dashed overflow-hidden relative group transition ${
                      thumbFile
                        ? 'border-pink-500/50 bg-zinc-800'
                        : 'border-zinc-600 bg-zinc-800/60 hover:border-pink-500/40'
                    }`}
                  >
                    {thumbPreview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={thumbPreview}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-zinc-400 gap-2 px-4">
                        <ImagePlus size={28} className="text-pink-400/80" />
                        <span className="text-sm font-medium text-zinc-200">
                          Add cover photo
                        </span>
                        <span className="text-[11px] text-zinc-500 text-center">
                          JPG, PNG or WebP · max 8MB
                        </span>
                      </div>
                    )}
                    {thumbPreview && (
                      <span className="absolute bottom-2 right-2 text-[11px] bg-black/70 px-2 py-1 rounded-lg">
                        Change / reframe
                      </span>
                    )}
                  </button>
                  {thumbFile && (
                    <button
                      type="button"
                      onClick={clearThumb}
                      className="mt-2 text-xs text-zinc-400 hover:text-white"
                    >
                      Remove photo
                    </button>
                  )}
                </div>

                <div>
                  <label className="text-sm text-zinc-400 mb-1.5 block">
                    Stream title
                  </label>
                  <input
                    value={liveTitle}
                    onChange={(e) => setLiveTitle(e.target.value.slice(0, 80))}
                    placeholder="What are you streaming?"
                    maxLength={80}
                    className="w-full bg-zinc-800 border border-zinc-700 rounded-xl px-4 py-3 text-sm outline-none focus:border-pink-500"
                  />
                  <p className="text-[11px] text-zinc-500 mt-1 text-right">
                    {liveTitle.length}/80
                  </p>
                </div>
                <div>
                  <label className="text-sm text-zinc-400 mb-1.5 block">
                    Tip goal (optional)
                  </label>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-500 text-sm">
                      £
                    </span>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={tipGoal}
                      onChange={(e) => setTipGoal(e.target.value)}
                      placeholder="0"
                      className="w-full bg-zinc-800 border border-zinc-700 rounded-xl pl-8 pr-4 py-3 text-sm outline-none focus:border-pink-500"
                    />
                  </div>
                  <p className="text-[11px] text-zinc-500 mt-1">
                    Fans will see a progress bar on your live.
                  </p>
                </div>
                {error && (
                  <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
                    {error}
                  </p>
                )}
                {!identityCheckComplete && (
                  <p className="text-center text-xs text-zinc-400">Checking Creator identity verification…</p>
                )}
                {identityCheckComplete && isCreator && !creatorIdentityApproved && (
                  <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-xl px-3 py-3">
                    Complete Xident Creator identity verification before using Creator features.
                  </p>
                )}
                <button
                  type="button"
                  onClick={goLive}
                  disabled={goingLive || !identityCheckComplete || (isCreator && !creatorIdentityApproved) || !liveTitle.trim() || !thumbFile}
                  className="w-full min-h-[48px] py-3.5 rounded-2xl bg-gradient-to-r from-pink-600 to-rose-500 font-semibold text-base disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {goingLive ? (
                    <>
                      <Loader2 size={18} className="animate-spin" /> Starting…
                    </>
                  ) : (
                    <>
                      <Radio size={18} /> Start live
                    </>
                  )}
                </button>
                {!thumbFile && (
                  <p className="text-center text-xs text-amber-400/90">
                    Cover image required to start
                  </p>
                )}
                <p className="text-center text-xs text-zinc-500">
                  Your browser will ask for camera & microphone
                </p>
              </div>
            </div>
          </div>
        )}

        {/* 16:9 crop / frame tool */}
        {showCrop && cropSrc && (
          <div className="fixed inset-0 z-[220] bg-black/90 flex flex-col items-center justify-center p-4">
            <div className="w-full max-w-lg">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold text-white">Frame your cover</h3>
                <button
                  type="button"
                  onClick={cancelCrop}
                  className="w-10 h-10 rounded-full bg-zinc-800 flex items-center justify-center text-zinc-400"
                >
                  <X size={20} />
                </button>
              </div>
              <p className="text-xs text-zinc-400 mb-3">
                Drag to reposition · use zoom so faces sit in the centre of the
                16:9 card
              </p>
              <div
                className="relative w-full aspect-video rounded-2xl overflow-hidden border border-zinc-700 bg-zinc-950 touch-none cursor-grab active:cursor-grabbing select-none"
                onPointerDown={onCropPointerDown}
                onPointerMove={onCropPointerMove}
                onPointerUp={onCropPointerUp}
                onPointerCancel={onCropPointerUp}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={cropSrc}
                  alt=""
                  draggable={false}
                  className="absolute max-w-none pointer-events-none"
                  style={{
                    width: `${100 * cropZoom}%`,
                    height: `${100 * cropZoom}%`,
                    left: '50%',
                    top: '50%',
                    transform: `translate(calc(-50% + ${cropOffset.x * 40}%), calc(-50% + ${cropOffset.y * 40}%))`,
                    objectFit: 'cover',
                  }}
                />
                <div className="absolute inset-0 pointer-events-none border-2 border-pink-500/40 rounded-2xl" />
                <div className="absolute inset-x-0 top-1/3 h-px bg-white/10 pointer-events-none" />
                <div className="absolute inset-x-0 top-2/3 h-px bg-white/10 pointer-events-none" />
                <div className="absolute inset-y-0 left-1/3 w-px bg-white/10 pointer-events-none" />
                <div className="absolute inset-y-0 left-2/3 w-px bg-white/10 pointer-events-none" />
              </div>
              <div className="flex items-center gap-3 mt-4">
                <button
                  type="button"
                  onClick={() =>
                    setCropZoom((z) => Math.max(1, Math.round((z - 0.15) * 100) / 100))
                  }
                  className="w-11 h-11 rounded-xl bg-zinc-800 border border-zinc-700 flex items-center justify-center text-zinc-300"
                >
                  <ZoomOut size={18} />
                </button>
                <input
                  type="range"
                  min={1}
                  max={2.5}
                  step={0.05}
                  value={cropZoom}
                  onChange={(e) => setCropZoom(Number(e.target.value))}
                  className="flex-1 accent-pink-500"
                />
                <button
                  type="button"
                  onClick={() =>
                    setCropZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100))
                  }
                  className="w-11 h-11 rounded-xl bg-zinc-800 border border-zinc-700 flex items-center justify-center text-zinc-300"
                >
                  <ZoomIn size={18} />
                </button>
              </div>
              <button
                type="button"
                onClick={() => void applyCrop()}
                className="mt-4 w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-pink-600 to-rose-500 font-semibold flex items-center justify-center gap-2"
              >
                <Check size={18} /> Use this frame
              </button>
            </div>
          </div>
        )}
      </div>
    </AuthGuard>
  );
}

export default function LiveIndexPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center">
          <Loader2 className="animate-spin text-pink-500" size={28} />
        </div>
      }
    >
      <LiveIndexInner />
    </Suspense>
  );
}


