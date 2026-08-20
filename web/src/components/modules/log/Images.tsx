import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, ImageOff, Maximize2, Minimize2, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { AnimatePresence, motion } from 'motion/react';
import { collectImagesFromBody, imageLabel, imageProxyURL, type LogImage } from '@/lib/log-images';
import { cn } from '@/lib/utils';

// ProxiedImage 优先让服务端中转远端图片，失败后再让服务端经系统代理重试一次。
function ProxiedImage({ image, className, variant, onClick }: {
    image: LogImage;
    className?: string;
    variant: 'thumbnail' | 'full';
    onClick?: (event: React.MouseEvent<HTMLImageElement>) => void;
}) {
    const t = useTranslations('log.card');
    const [useUpstreamProxy, setUseUpstreamProxy] = useState(false);
    const [failed, setFailed] = useState(false);
    const label = imageLabel(image, t('inlineImage'));

    if (failed) {
        return (
            <span
                title={t('imageUnavailable')}
                className={cn('flex flex-col items-center justify-center gap-2 bg-muted/60 text-muted-foreground', className)}
            >
                <ImageOff className={variant === 'full' ? 'size-6' : 'size-4'} />
                {variant === 'full' && <span className="text-xs">{t('imageUnavailable')}</span>}
            </span>
        );
    }

    return (
        <img
            src={image.dataURL ?? imageProxyURL(image.remoteURL ?? '', useUpstreamProxy)}
            alt={label}
            loading={variant === 'thumbnail' ? 'lazy' : undefined}
            decoding="async"
            className={className}
            onClick={onClick}
            onError={() => {
                if (image.remoteURL && !useUpstreamProxy) setUseUpstreamProxy(true);
                else setFailed(true);
            }}
        />
    );
}

// LogImageStrip 在正文上方列出该请求或响应携带的图片缩略图。
export function LogImageStrip({ content, onSelect }: { content: string | object | undefined; onSelect: (image: LogImage) => void }) {
    const t = useTranslations('log.card');
    const images = useMemo(() => collectImagesFromBody(content), [content]);

    if (!images.length) return null;

    return (
        <div className="sticky top-0 z-10 flex items-center gap-2 overflow-x-auto border-b border-border bg-muted/60 px-3 py-2 backdrop-blur-sm">
            <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                {t('images')} · {images.length}
            </span>
            {images.map((image) => (
                <button
                    key={image.key}
                    type="button"
                    title={imageLabel(image, t('inlineImage'))}
                    onClick={() => onSelect(image)}
                    className="size-12 shrink-0 overflow-hidden rounded-lg border border-border bg-background transition-colors hover:border-primary"
                >
                    <ProxiedImage image={image} variant="thumbnail" className="size-full object-cover" />
                </button>
            ))}
        </div>
    );
}

// LogImageViewer 在日志详情弹窗内部铺满一层图片查看层，避免与弹窗自身的关闭行为冲突。
export function LogImageViewer({ image, onClose }: { image: LogImage | null; onClose: () => void }) {
    useEffect(() => {
        if (!image) return;
        // 捕获阶段拦截 Escape，让它只关闭图片查看层而不是整个日志详情弹窗。
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
        };
        document.addEventListener('keydown', handleKeyDown, true);
        return () => document.removeEventListener('keydown', handleKeyDown, true);
    }, [image, onClose]);

    return (
        <AnimatePresence>
            {image && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.15 }}
                    className="absolute inset-0 z-30 flex flex-col rounded-3xl bg-background/95 backdrop-blur-sm"
                >
                    <ImageViewerBody key={image.key} image={image} onClose={onClose} />
                </motion.div>
            )}
        </AnimatePresence>
    );
}

// ImageViewerBody 按图片重新挂载，因此缩放状态随切换图片自然重置。
function ImageViewerBody({ image, onClose }: { image: LogImage; onClose: () => void }) {
    const t = useTranslations('log.card');
    const [actualSize, setActualSize] = useState(false);

    return (
        <>
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
                <span className="truncate text-xs text-muted-foreground" title={image.remoteURL}>
                    {imageLabel(image, t('inlineImage'))}
                </span>
                <button
                    type="button"
                    onClick={() => setActualSize((current) => !current)}
                    title={actualSize ? t('fitImage') : t('actualSize')}
                    className="ml-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    {actualSize ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                </button>
                {image.remoteURL && (
                    <a
                        href={imageProxyURL(image.remoteURL)}
                        target="_blank"
                        rel="noreferrer"
                        title={t('openImage')}
                        className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                        <ExternalLink className="size-4" />
                    </a>
                )}
                <button
                    type="button"
                    onClick={onClose}
                    title={t('closeImage')}
                    className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <X className="size-4" />
                </button>
            </div>
            <div
                onClick={onClose}
                className={cn('min-h-0 flex-1 p-4', actualSize ? 'overflow-auto' : 'flex items-center justify-center')}
            >
                <ProxiedImage
                    image={image}
                    variant="full"
                    onClick={(event) => {
                        event.stopPropagation();
                        setActualSize((current) => !current);
                    }}
                    className={cn(
                        'cursor-zoom-in rounded-xl',
                        actualSize ? 'max-w-none cursor-zoom-out' : 'max-h-full max-w-full object-contain'
                    )}
                />
            </div>
        </>
    );
}
