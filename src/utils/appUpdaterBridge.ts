import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface ApkDownloadProgressEvent {
  percent: number;
  bytesDownloaded: number;
  totalBytes: number;
}

export type ApkInstallStatus = 'installing' | 'permission_required';

export interface ApkInstallResult {
  status: ApkInstallStatus;
  filePath: string;
}

interface AppUpdaterPluginInterface {
  downloadAndInstallApk(options: {
    url: string;
    fileName?: string;
  }): Promise<ApkInstallResult>;
  installDownloadedApk(options?: {
    filePath?: string;
  }): Promise<ApkInstallResult>;
  addListener(
    eventName: 'apkDownloadProgress',
    listenerFunc: (event: ApkDownloadProgressEvent) => void
  ): Promise<PluginListenerHandle>;
}

const AppUpdater = registerPlugin<AppUpdaterPluginInterface>('AppUpdater');

export function isInAppApkUpdateSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function downloadAndInstallApk(
  url: string,
  fileName?: string
): Promise<ApkInstallResult> {
  return AppUpdater.downloadAndInstallApk({ url, fileName });
}

export async function installDownloadedApk(
  filePath?: string
): Promise<ApkInstallResult> {
  return AppUpdater.installDownloadedApk(filePath ? { filePath } : {});
}

export async function addApkDownloadProgressListener(
  callback: (event: ApkDownloadProgressEvent) => void
): Promise<PluginListenerHandle | null> {
  if (!isInAppApkUpdateSupported()) return null;
  try {
    return await AppUpdater.addListener('apkDownloadProgress', callback);
  } catch {
    return null;
  }
}
