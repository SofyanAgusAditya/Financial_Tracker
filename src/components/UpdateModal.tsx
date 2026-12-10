import React, { useEffect, useRef, useState } from 'react';
import type { PluginListenerHandle } from '@capacitor/core';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  PackageCheck,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { Language, getDateLocale, useLanguage } from '../utils/i18n';
import {
  APP_VERSION,
  ReleaseUpdateInfo,
  openReleaseUrl,
} from '../utils/updateChecker';
import {
  ApkDownloadProgressEvent,
  addApkDownloadProgressListener,
  downloadAndInstallApk,
  installDownloadedApk,
  isInAppApkUpdateSupported,
} from '../utils/appUpdaterBridge';

export interface UpdateModalProps {
  isOpen: boolean;
  release: ReleaseUpdateInfo | null;
  currentVersion?: string;
  onClose: () => void;
  onUpdateNow: (release: ReleaseUpdateInfo) => void;
}

type UpdateDownloadPhase =
  | 'idle'
  | 'downloading'
  | 'installing'
  | 'permission_required'
  | 'error';

function formatReleaseNotesLines(rawNotes: string): Array<{ isBullet: boolean; text: string }> {
  return rawNotes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^[-*_]{3,}$/.test(line))
    .map((line) => {
      if (/^[-*•]\s+/.test(line)) {
        return {
          isBullet: true,
          text: line.replace(/^[-*•]\s+/, '').trim(),
        };
      }
      return {
        isBullet: false,
        text: line.replace(/^#{1,6}\s+/, '').trim(),
      };
    })
    .filter((entry) => entry.text.length > 0);
}

function formatMegabytes(bytes: number, lang: Language): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  return `${mb.toLocaleString(getDateLocale(lang), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} MB`;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  isOpen,
  release,
  currentVersion = APP_VERSION,
  onClose,
  onUpdateNow,
}) => {
  const { lang, t } = useLanguage();
  const [phase, setPhase] = useState<UpdateDownloadPhase>('idle');
  const [progress, setProgress] = useState<ApkDownloadProgressEvent>({
    percent: 0,
    bytesDownloaded: 0,
    totalBytes: 0,
  });
  const [downloadedFilePath, setDownloadedFilePath] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;
  const activeVersionRef = useRef<string | undefined>(release?.version);
  activeVersionRef.current = release?.version;

  const isDownloading = phase === 'downloading';
  const canInAppApkUpdate =
    isInAppApkUpdateSupported() && Boolean(release?.apkDownloadUrl);

  useEffect(() => {
    setPhase('idle');
    setProgress({ percent: 0, bytesDownloaded: 0, totalBytes: 0 });
    setDownloadedFilePath(null);
    setErrorMessage(null);
  }, [isOpen, release?.version]);

  useEffect(() => {
    if (!isOpen || !isInAppApkUpdateSupported()) return;

    let cancelled = false;
    let listenerHandle: PluginListenerHandle | null = null;

    void addApkDownloadProgressListener((event) => {
      if (cancelled || !isOpenRef.current) return;
      const safePercent = Math.max(0, Math.min(100, Math.round(event.percent ?? 0)));
      const safeDownloaded = Math.max(0, Number(event.bytesDownloaded ?? 0));
      const safeTotal = Math.max(0, Number(event.totalBytes ?? 0));
      setProgress({
        percent: safePercent,
        bytesDownloaded: safeDownloaded,
        totalBytes: safeTotal,
      });
    }).then((handle) => {
      if (cancelled) {
        if (handle) void handle.remove();
      } else {
        listenerHandle = handle;
      }
    });

    return () => {
      cancelled = true;
      if (listenerHandle) {
        void listenerHandle.remove();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isDownloading) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isDownloading, onClose]);

  if (!isOpen || !release) return null;

  let publishedLabel: string | null = null;
  if (release.publishedAt) {
    const parsedDate = new Date(release.publishedAt);
    if (!Number.isNaN(parsedDate.getTime())) {
      publishedLabel = parsedDate.toLocaleDateString(getDateLocale(lang), {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
  }

  const parsedNoteLines = release.notes ? formatReleaseNotesLines(release.notes) : [];

  const handleStartInAppDownload = async () => {
    if (isDownloading) return;
    if (!canInAppApkUpdate || !release.apkDownloadUrl) {
      onUpdateNow(release);
      return;
    }

    const requestVersion = release.version;
    setPhase('downloading');
    setProgress({ percent: 0, bytesDownloaded: 0, totalBytes: 0 });
    setErrorMessage(null);

    try {
      const targetFileName =
        release.apkFileName || `financial-tracker-v${release.version}.apk`;
      const result = await downloadAndInstallApk(
        release.apkDownloadUrl,
        targetFileName
      );

      if (!isOpenRef.current || activeVersionRef.current !== requestVersion) {
        return;
      }

      setDownloadedFilePath(result.filePath || null);
      setProgress((prev) => ({
        percent: 100,
        bytesDownloaded: prev.totalBytes > 0 ? prev.totalBytes : prev.bytesDownloaded,
        totalBytes: prev.totalBytes > 0 ? prev.totalBytes : prev.bytesDownloaded,
      }));

      if (result.status === 'permission_required') {
        setPhase('permission_required');
      } else {
        setPhase('installing');
      }
    } catch {
      if (!isOpenRef.current || activeVersionRef.current !== requestVersion) {
        return;
      }
      setPhase('error');
      setErrorMessage(t.updateModal.downloadFailed);
    }
  };

  const handleInstallExistingApk = async () => {
    if (isDownloading) return;
    const requestVersion = release.version;
    setErrorMessage(null);

    try {
      const result = await installDownloadedApk(downloadedFilePath ?? undefined);
      if (!isOpenRef.current || activeVersionRef.current !== requestVersion) {
        return;
      }
      setDownloadedFilePath(result.filePath || downloadedFilePath);
      if (result.status === 'permission_required') {
        setPhase('permission_required');
      } else {
        setPhase('installing');
      }
    } catch {
      if (!isOpenRef.current || activeVersionRef.current !== requestVersion) {
        return;
      }
      setPhase('error');
      setErrorMessage(t.updateModal.installFileMissing);
    }
  };

  const handlePrimaryAction = () => {
    if (phase === 'permission_required' || phase === 'installing') {
      void handleInstallExistingApk();
      return;
    }
    void handleStartInAppDownload();
  };

  const progressStatusLabel = (() => {
    if (phase === 'installing' || (phase === 'downloading' && progress.percent >= 100)) {
      return t.updateModal.openingInstaller;
    }
    if (progress.totalBytes > 0) {
      return t.updateModal.downloadingProgress(
        progress.percent,
        formatMegabytes(progress.bytesDownloaded, lang),
        formatMegabytes(progress.totalBytes, lang)
      );
    }
    if (progress.bytesDownloaded > 0) {
      return t.updateModal.downloadingUnknownSize(
        formatMegabytes(progress.bytesDownloaded, lang)
      );
    }
    return t.updateModal.preparingDownload;
  })();

  const primaryButtonLabel = (() => {
    if (phase === 'downloading') return t.updateModal.downloadingBtn;
    if (phase === 'permission_required') return t.updateModal.installNowBtn;
    if (phase === 'installing') return t.updateModal.reopenInstallerBtn;
    if (phase === 'error') return t.updateModal.retryDownloadBtn;
    return t.updateModal.updateNowBtn;
  })();

  return (
    <div className="fixed inset-0 z-50 bg-[#121118]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4">
      <div
        onClick={() => {
          if (!isDownloading) onClose();
        }}
        aria-hidden="true"
        className="absolute inset-0"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.updateModal.title}
        className="relative w-full max-w-lg max-h-[92dvh] overflow-y-auto overscroll-contain bg-white dark:bg-[#181720] rounded-t-[28px] sm:rounded-3xl border border-[#EAE5DC] dark:border-[#262432] shadow-2xl p-4 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6 space-y-4"
      >
        <div className="mx-auto -mt-1 mb-1 h-1.5 w-10 rounded-full bg-[#DED6CA] dark:bg-[#3A3450] sm:hidden" />

        {/* Header */}
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F1ECE3] dark:border-[#252230]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#704BEA]/15 dark:bg-[#B8B2FF]/15 text-[#704BEA] dark:text-[#B8B2FF] flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-[#16151D] dark:text-white truncate">
                {t.updateModal.title}
              </h3>
              <p className="text-xs text-[#706B82] dark:text-[#9D98AC] truncate">
                {t.updateModal.subtitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isDownloading}
            onClick={onClose}
            aria-label={t.updateModal.closeAria}
            className="min-w-[44px] min-h-[44px] -my-2 -mr-2 flex items-center justify-center rounded-xl text-[#706B82] hover:text-[#16151D] dark:hover:text-white disabled:opacity-40 disabled:cursor-not-allowed shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Version Comparison Card */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-[#FAF7F2] dark:bg-[#1E1D27] border border-[#EAE5DC] dark:border-[#2D2A3B] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#704BEA] dark:text-[#B8B2FF]">
              {t.updateModal.versionLabel}
            </span>
            {publishedLabel && (
              <span className="text-[11px] font-mono text-[#706B82] dark:text-[#9D98AC]">
                {t.updateModal.publishedPrefix(publishedLabel)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
            <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#181720] border border-[#DDD7CD] dark:border-[#2D2A3B] text-xs font-semibold text-[#706B82] dark:text-[#9D98AC]">
              v{currentVersion}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-[#704BEA] dark:text-[#B8B2FF] shrink-0" />
            <span className="px-2.5 py-1 rounded-lg bg-[#704BEA] text-white dark:bg-[#B8B2FF] dark:text-[#121118] text-xs font-extrabold shadow-xs">
              v{release.version}
            </span>
          </div>

          <div className="text-sm font-bold text-[#16151D] dark:text-white break-words">
            {release.title}
          </div>
        </div>

        {/* Release Notes */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-[#FAF7F2] dark:bg-[#1E1D27] border border-[#EAE5DC] dark:border-[#2D2A3B] space-y-2">
          <div className="text-xs font-bold text-[#16151D] dark:text-white">
            {t.updateModal.releaseNotesTitle}
          </div>
          <div className="max-h-48 overflow-y-auto pr-1 space-y-1.5 text-xs leading-relaxed text-[#5B5670] dark:text-[#C5C0D4]">
            {parsedNoteLines.length > 0 ? (
              parsedNoteLines.map((item, idx) =>
                item.isBullet ? (
                  <div key={idx} className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[#704BEA] dark:bg-[#B8B2FF] shrink-0" />
                    <span className="min-w-0 break-words">{item.text}</span>
                  </div>
                ) : (
                  <p key={idx} className="break-words">
                    {item.text}
                  </p>
                )
              )
            ) : (
              <p>{t.updateModal.noReleaseNotes}</p>
            )}
          </div>
        </div>

        {/* Download Progress & Status Panel */}
        {(phase === 'downloading' || phase === 'installing') && (
          <div
            role="status"
            aria-live="polite"
            className="p-3.5 rounded-2xl bg-[#FAF7F2] dark:bg-[#1E1D27] border border-[#704BEA]/30 dark:border-[#B8B2FF]/30 space-y-2.5"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[#16151D] dark:text-white">
              {phase === 'installing' || progress.percent >= 100 ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin text-[#704BEA] dark:text-[#B8B2FF]" />
              )}
              <span className="min-w-0 break-words tabular-nums">
                {progressStatusLabel}
              </span>
            </div>

            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={phase === 'installing' ? 100 : progress.percent}
              className="w-full h-2.5 rounded-full bg-[#E8E2D7] dark:bg-[#2A2738] overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-[#704BEA] dark:bg-[#B8B2FF] transition-all duration-150"
                style={{
                  width: `${phase === 'installing' ? 100 : progress.percent}%`,
                }}
              />
            </div>
          </div>
        )}

        {phase === 'permission_required' && (
          <div
            role="status"
            aria-live="polite"
            className="p-3.5 rounded-2xl border bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5"
          >
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0 break-words leading-relaxed font-medium">
              {t.updateModal.permissionRequiredGuide}
            </span>
          </div>
        )}

        {phase === 'error' && errorMessage && (
          <div
            role="alert"
            className="p-3.5 rounded-2xl border bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-300 flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <span className="min-w-0 break-words leading-relaxed font-medium">
              {errorMessage}
            </span>
          </div>
        )}

        {/* Action Buttons */}
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-col sm:flex-row-reverse gap-2">
            <button
              type="button"
              disabled={isDownloading}
              onClick={handlePrimaryAction}
              className="w-full sm:flex-1 min-h-[44px] px-4 py-2.5 text-xs font-bold bg-[#704BEA] hover:bg-[#5E38DB] text-white dark:bg-[#B8B2FF] dark:text-[#121118] dark:hover:bg-[#A8A0FC] disabled:opacity-65 disabled:cursor-not-allowed rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2 btn-tactile cursor-pointer"
            >
              {phase === 'downloading' ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
              ) : phase === 'permission_required' || phase === 'installing' ? (
                <PackageCheck className="w-4 h-4 shrink-0" />
              ) : canInAppApkUpdate ? (
                <Download className="w-4 h-4 shrink-0" />
              ) : (
                <ExternalLink className="w-4 h-4 shrink-0" />
              )}
              <span>{primaryButtonLabel}</span>
            </button>

            <button
              type="button"
              disabled={isDownloading}
              onClick={onClose}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 text-xs font-semibold text-[#706B82] dark:text-[#9D98AC] bg-[#FAF7F2] dark:bg-[#1E1D27] border border-[#DDD7CD] dark:border-[#2D2A3B] hover:bg-[#F1ECE3] dark:hover:bg-[#262432] disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors cursor-pointer"
            >
              {t.updateModal.laterBtn}
            </button>
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => openReleaseUrl(release)}
              className="min-h-[36px] px-2.5 py-1 text-[11px] font-medium text-[#706B82] dark:text-[#9D98AC] hover:text-[#704BEA] dark:hover:text-[#B8B2FF] hover:underline inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3 h-3 shrink-0" />
              <span>{t.updateModal.downloadViaBrowser}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
