import { useEffect, useState } from 'react';
import { X, ZoomIn, ZoomOut, RotateCw, RotateCcw, ExternalLink, ChevronLeft, ChevronRight } from 'lucide-react';
import { invoke } from '../../lib/ipc';

export function ImageLightbox({
  images,
  initialIndex = 0,
  onClose
}: {
  images: string[];
  initialIndex?: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(Math.min(Math.max(0, initialIndex), Math.max(0, images.length - 1)));
  const [scale, setScale] = useState(1);
  const [rotate, setRotate] = useState(0);

  const currentUrl = images[index] || '';
  const hasMultiple = images.length > 1;

  const resetView = () => {
    setScale(1);
    setRotate(0);
  };

  const goPrev = () => {
    if (!hasMultiple) return;
    setIndex((i) => (i - 1 + images.length) % images.length);
    resetView();
  };

  const goNext = () => {
    if (!hasMultiple) return;
    setIndex((i) => (i + 1) % images.length);
    resetView();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') goPrev();
      else if (e.key === 'ArrowRight') goNext();
      else if (e.key === '+' || e.key === '=') setScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))));
      else if (e.key === '-') setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [images.length]);

  if (!currentUrl) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-xs select-none"
      onClick={onClose}
      onWheel={(e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        setScale((s) => Math.min(3, Math.max(0.5, Number((s + delta).toFixed(2)))));
      }}
    >
      {/* 顶部工具栏 */}
      <div
        className="h-12 px-4 flex items-center justify-between text-white/90 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-[12px] text-white/70">
          {hasMultiple ? `${index + 1} / ${images.length}` : '图片预览'} · {Math.round(scale * 100)}%
        </div>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
            title="缩小 (-)"
            className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            onClick={() => setScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))))}
            title="放大 (+)"
            className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            onClick={resetView}
            title="重置 1:1"
            className="px-2 h-8 rounded-lg flex items-center justify-center text-[12px] hover:bg-white/15 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1" /> 1:1
          </button>
          <button
            onClick={() => setRotate((r) => (r + 90) % 360)}
            title="旋转 90°"
            className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
          </button>
          <button
            onClick={() => invoke('desktop.openExternal', { target: currentUrl }).catch(() => {})}
            title="在浏览器中打开原图"
            className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 cursor-pointer"
          >
            <ExternalLink className="w-4 h-4" />
          </button>
          <div className="w-px h-4 bg-white/20 mx-1" />
          <button
            onClick={onClose}
            title="关闭 (Esc)"
            className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 主图片区 */}
      <div className="flex-1 min-h-0 relative flex items-center justify-center p-6 overflow-hidden">
        {hasMultiple ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            title="上一张 (←)"
            className="absolute left-4 z-10 w-10 h-10 rounded-full bg-black/50 hover:bg-black/75 text-white flex items-center justify-center cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        ) : null}

        <img
          src={currentUrl}
          alt="预览大图"
          onClick={(e) => e.stopPropagation()}
          style={{
            transform: `scale(${scale}) rotate(${rotate}deg)`,
            transition: 'transform 120ms ease-out'
          }}
          className="max-w-full max-h-full object-contain rounded shadow-2xl"
        />

        {hasMultiple ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            title="下一张 (→)"
            className="absolute right-4 z-10 w-10 h-10 rounded-full bg-black/50 hover:bg-black/75 text-white flex items-center justify-center cursor-pointer"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
