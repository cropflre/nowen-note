import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, SkipBack, SkipForward, Volume2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  detectSegmentLang,
  extractReadableSegments,
  isReadAloudSupported,
  READ_ALOUD_RATES,
  type ReadAloudRate,
} from "@/lib/readAloud";
import { toast } from "@/lib/toast";

interface ReadAloudBarProps {
  open: boolean;
  noteId: string;
  title: string;
  contentText: string;
  onClose: () => void;
}

/**
 * 紧凑悬浮文字朗读条（Issue #336）：
 * - 按短句队列驱动原生 speechSynthesis，自动跨过代码块/Mermaid 源码；
 * - 切换笔记、关闭或组件卸载时自动停止，绝不残留后台语音。
 */
export default function ReadAloudBar({
  open,
  noteId,
  title,
  contentText,
  onClose,
}: ReadAloudBarProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage || i18n.language || "zh").toLowerCase().startsWith("zh");

  const [segments, setSegments] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [rate, setRate] = useState<ReadAloudRate>(1);

  const segmentsRef = useRef<string[]>([]);
  const rateRef = useRef<ReadAloudRate>(rate);
  const sessionRef = useRef(0);
  rateRef.current = rate;

  const stopSpeech = useCallback(() => {
    sessionRef.current += 1;
    if (isReadAloudSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setPlaying(false);
    setPaused(false);
  }, []);

  const speakAt = useCallback((nextIndex: number) => {
    if (!isReadAloudSupported()) return;
    const list = segmentsRef.current;
    if (nextIndex < 0 || nextIndex >= list.length) {
      stopSpeech();
      setIndex(0);
      return;
    }

    const sessionId = ++sessionRef.current;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }

    const text = list[nextIndex];
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = detectSegmentLang(text);
    utterance.rate = rateRef.current;

    utterance.onend = () => {
      if (sessionRef.current !== sessionId) return;
      if (nextIndex + 1 < segmentsRef.current.length) {
        speakAt(nextIndex + 1);
      } else {
        setPlaying(false);
        setPaused(false);
        setIndex(0);
      }
    };
    utterance.onerror = () => {
      if (sessionRef.current !== sessionId) return;
      setPlaying(false);
      setPaused(false);
    };

    setIndex(nextIndex);
    setPlaying(true);
    setPaused(false);
    window.speechSynthesis.speak(utterance);
  }, [stopSpeech]);

  // 打开时切分正文并自动开始朗读；关闭或切换笔记时停止
  useEffect(() => {
    if (!open) {
      stopSpeech();
      return;
    }
    if (!isReadAloudSupported()) {
      toast.error(isZh ? "当前浏览器或设备不支持系统语音朗读" : "Speech synthesis is not supported on this device");
      onClose();
      return;
    }
    const nextSegments = extractReadableSegments(title, contentText);
    if (nextSegments.length === 0) {
      toast.info(isZh ? "当前文档没有可朗读的正文内容" : "No readable text found in this note");
      onClose();
      return;
    }
    segmentsRef.current = nextSegments;
    setSegments(nextSegments);
    speakAt(0);
    return () => {
      stopSpeech();
    };
    // 仅在 open 或 noteId 切换时重新切分并朗读，避免编辑打字时反复重启朗读
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, noteId]);

  const handleTogglePlay = () => {
    if (!isReadAloudSupported()) return;
    if (playing && !paused) {
      try {
        window.speechSynthesis.pause();
        setPaused(true);
      } catch {
        stopSpeech();
      }
      return;
    }
    if (playing && paused) {
      try {
        window.speechSynthesis.resume();
        setPaused(false);
      } catch {
        speakAt(index);
      }
      return;
    }
    speakAt(index);
  };

  const handleCycleRate = () => {
    const pos = READ_ALOUD_RATES.indexOf(rate);
    const nextRate = READ_ALOUD_RATES[(pos + 1) % READ_ALOUD_RATES.length];
    rateRef.current = nextRate;
    setRate(nextRate);
    if (playing && !paused) {
      speakAt(index);
    }
  };

  if (!open || segments.length === 0) return null;

  const currentText = segments[index] ?? "";

  return (
    <div
      role="region"
      aria-label={isZh ? "语音朗读控制条" : "Read aloud controls"}
      className="fixed bottom-4 left-1/2 z-[75] flex w-[min(92vw,520px)] -translate-x-1/2 items-center gap-2 rounded-2xl border border-app-border bg-app-elevated/95 px-3 py-2 shadow-xl backdrop-blur-md"
    >
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-accent-primary/12 text-accent-primary">
        <Volume2 size={15} />
      </div>

      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium text-tx-primary">{currentText}</div>
        <div className="text-[10px] tabular-nums text-tx-tertiary">
          {index + 1} / {segments.length} · {rate}x
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => speakAt(Math.max(0, index - 1))}
          disabled={index <= 0}
          title={isZh ? "上一句" : "Previous"}
          aria-label={isZh ? "上一句" : "Previous"}
          className="rounded-lg p-1.5 text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:opacity-35"
        >
          <SkipBack size={14} />
        </button>
        <button
          type="button"
          onClick={handleTogglePlay}
          title={playing && !paused ? (isZh ? "暂停" : "Pause") : (isZh ? "继续朗读" : "Play")}
          aria-label={playing && !paused ? (isZh ? "暂停" : "Pause") : (isZh ? "继续朗读" : "Play")}
          className="rounded-lg bg-accent-primary/12 p-1.5 text-accent-primary hover:bg-accent-primary/20"
        >
          {playing && !paused ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <button
          type="button"
          onClick={() => speakAt(Math.min(segments.length - 1, index + 1))}
          disabled={index >= segments.length - 1}
          title={isZh ? "下一句" : "Next"}
          aria-label={isZh ? "下一句" : "Next"}
          className="rounded-lg p-1.5 text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:opacity-35"
        >
          <SkipForward size={14} />
        </button>
        <button
          type="button"
          onClick={handleCycleRate}
          title={isZh ? "切换语速" : "Change speed"}
          className="rounded-lg px-1.5 py-1 text-[11px] font-mono font-medium text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
        >
          {rate}x
        </button>
        <button
          type="button"
          onClick={() => {
            stopSpeech();
            onClose();
          }}
          title={isZh ? "停止朗读" : "Stop"}
          aria-label={isZh ? "停止朗读" : "Stop"}
          className="rounded-lg p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
