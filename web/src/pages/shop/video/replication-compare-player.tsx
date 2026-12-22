import { Maximize2, Minimize2, Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { formatDurationSec } from "./video-helpers";

export type CompareAudioSource = "result" | "source" | "mute";

export interface ReplicationComparePlayerProps {
    sourceSrc: string;
    resultSrc: string;
    leftLabel?: string;
    rightLabel?: string;
}

/**
 * 原片与复刻成片左右同步并排对比播放器。
 * 共用播放/暂停/重播/进度条控制两个 <video> 的 currentTime 严格对齐，并保证同一时刻最多只有一路出声。
 */
export function ReplicationComparePlayer({ sourceSrc, resultSrc, leftLabel = "参考原片", rightLabel = "复刻成片" }: ReplicationComparePlayerProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const sourceRef = useRef<HTMLVideoElement>(null);
    const resultRef = useRef<HTMLVideoElement>(null);

    const [playing, setPlaying] = useState(false);
    const [fraction, setFraction] = useState(0);
    const [audioSource, setAudioSource] = useState<CompareAudioSource>("result");
    const [sourceDuration, setSourceDuration] = useState(0);
    const [resultDuration, setResultDuration] = useState(0);
    const [isFullscreen, setIsFullscreen] = useState(false);

    useEffect(() => {
        const srcEl = sourceRef.current;
        const resEl = resultRef.current;
        if (srcEl) srcEl.muted = audioSource !== "source";
        if (resEl) resEl.muted = audioSource !== "result";
    }, [audioSource, sourceSrc, resultSrc]);

    useEffect(() => {
        setPlaying(false);
        setFraction(0);
        setSourceDuration(0);
        setResultDuration(0);
    }, [sourceSrc, resultSrc]);

    useEffect(() => {
        const onFsChange = () => {
            setIsFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === containerRef.current));
        };
        document.addEventListener("fullscreenchange", onFsChange);
        return () => {
            document.removeEventListener("fullscreenchange", onFsChange);
            sourceRef.current?.pause();
            resultRef.current?.pause();
        };
    }, []);

    const seekFraction = useCallback((next: number) => {
        const clamped = Math.max(0, Math.min(1, next));
        const srcEl = sourceRef.current;
        const resEl = resultRef.current;
        if (srcEl && Number.isFinite(srcEl.duration) && srcEl.duration > 0) {
            srcEl.currentTime = srcEl.duration * clamped;
        }
        if (resEl && Number.isFinite(resEl.duration) && resEl.duration > 0) {
            resEl.currentTime = resEl.duration * clamped;
        }
        setFraction(clamped);
    }, []);

    const pauseBoth = useCallback(() => {
        sourceRef.current?.pause();
        resultRef.current?.pause();
        setPlaying(false);
    }, []);

    const playBoth = useCallback(async () => {
        const srcEl = sourceRef.current;
        const resEl = resultRef.current;
        if (!srcEl && !resEl) return;
        if (fraction >= 0.995) {
            seekFraction(0);
        }
        if (srcEl) srcEl.muted = audioSource !== "source";
        if (resEl) resEl.muted = audioSource !== "result";
        const tasks: Promise<void>[] = [];
        if (srcEl) tasks.push(srcEl.play());
        if (resEl) tasks.push(resEl.play());
        await Promise.allSettled(tasks);
        setPlaying(Boolean((resEl && !resEl.paused) || (srcEl && !srcEl.paused)));
    }, [audioSource, fraction, seekFraction]);

    const togglePlay = useCallback(() => {
        if (playing) pauseBoth();
        else void playBoth();
    }, [pauseBoth, playBoth, playing]);

    const replayBoth = useCallback(() => {
        seekFraction(0);
        void playBoth();
    }, [playBoth, seekFraction]);

    const toggleFullscreen = useCallback(async () => {
        const box = containerRef.current;
        if (!box) return;
        try {
            if (document.fullscreenElement === box) await document.exitFullscreen();
            else await box.requestFullscreen();
        } catch {
            // 浏览器限制全屏时静默忽略
        }
    }, []);

    const effectiveDuration = resultDuration || sourceDuration || 0;
    const currentSeconds = effectiveDuration * fraction;

    return (
        <div ref={containerRef} className="sv-compare-player" aria-label="原片与复刻成片同步对比播放器">
            <div className="sv-compare-stage" onClick={togglePlay}>
                <div className="sv-compare-pane">
                    <span className="sv-compare-badge">{leftLabel}</span>
                    {sourceSrc ? (
                        <video
                            ref={sourceRef}
                            src={sourceSrc}
                            muted={audioSource !== "source"}
                            playsInline
                            preload="metadata"
                            aria-label="原片对比视频"
                            onLoadedMetadata={(event) => {
                                const dur = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
                                setSourceDuration(dur);
                            }}
                            onTimeUpdate={(event) => {
                                if (!resultDuration && sourceDuration > 0) {
                                    setFraction(Math.max(0, Math.min(1, event.currentTarget.currentTime / sourceDuration)));
                                }
                            }}
                            onEnded={() => {
                                if (!resultDuration) pauseBoth();
                            }}
                        />
                    ) : (
                        <div className="sv-compare-empty">暂无参考原片预览</div>
                    )}
                </div>

                <div className="sv-compare-pane">
                    <span className="sv-compare-badge is-result">{rightLabel}</span>
                    {resultSrc ? (
                        <video
                            ref={resultRef}
                            src={resultSrc}
                            muted={audioSource !== "result"}
                            playsInline
                            preload="metadata"
                            aria-label="复刻成片对比视频"
                            onLoadedMetadata={(event) => {
                                const dur = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
                                setResultDuration(dur);
                            }}
                            onTimeUpdate={(event) => {
                                const dur = event.currentTarget.duration;
                                if (!Number.isFinite(dur) || dur <= 0) return;
                                const next = Math.max(0, Math.min(1, event.currentTarget.currentTime / dur));
                                setFraction(next);
                                const srcEl = sourceRef.current;
                                if (srcEl && !event.currentTarget.paused && Number.isFinite(srcEl.duration) && srcEl.duration > 0) {
                                    const targetSrcTime = srcEl.duration * next;
                                    if (Math.abs(srcEl.currentTime - targetSrcTime) > 0.35 && targetSrcTime < srcEl.duration) {
                                        srcEl.currentTime = targetSrcTime;
                                    }
                                }
                            }}
                            onEnded={() => {
                                setFraction(1);
                                pauseBoth();
                            }}
                        />
                    ) : (
                        <div className="sv-compare-empty">合成完成后可在此并排播放</div>
                    )}
                </div>
            </div>

            <div className="sv-compare-controls" onClick={(event) => event.stopPropagation()}>
                <button type="button" className="sv-compare-icon-btn" aria-label={playing ? "同步暂停" : "同步播放"} title={playing ? "同步暂停" : "同步播放"} onClick={togglePlay}>
                    {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                </button>
                <button type="button" className="sv-compare-icon-btn" aria-label="重新同步播放" title="重新同步播放" onClick={replayBoth}>
                    <RotateCcw className="size-3.5" />
                </button>

                <input
                    type="range"
                    className="sv-compare-range"
                    aria-label="同步播放进度"
                    min={0}
                    max={1000}
                    value={Math.round(fraction * 1000)}
                    onChange={(event) => {
                        pauseBoth();
                        seekFraction(Number(event.target.value) / 1000);
                    }}
                />

                <span className="sv-compare-time">
                    {formatDurationSec(currentSeconds)} / {formatDurationSec(effectiveDuration)}
                </span>

                <div className="sv-compare-audio-switch" role="radiogroup" aria-label="对比音频来源">
                    {(
                        [
                            ["result", "成片音"],
                            ["source", "原片音"],
                            ["mute", "静音"],
                        ] as const
                    ).map(([key, label]) => {
                        const active = audioSource === key;
                        return (
                            <button key={key} type="button" role="radio" aria-checked={active} className={active ? "sv-compare-audio-btn is-active" : "sv-compare-audio-btn"} onClick={() => setAudioSource(key)}>
                                {key === "mute" ? <VolumeX className="size-3" /> : active ? <Volume2 className="size-3" /> : null}
                                <span>{label}</span>
                            </button>
                        );
                    })}
                </div>

                <button type="button" className="sv-compare-icon-btn" aria-label={isFullscreen ? "退出全屏" : "全屏对比"} title={isFullscreen ? "退出全屏" : "全屏对比"} onClick={() => void toggleFullscreen()}>
                    {isFullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                </button>
            </div>
        </div>
    );
}
