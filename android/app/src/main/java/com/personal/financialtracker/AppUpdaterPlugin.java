package com.personal.financialtracker;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.TextUtils;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String DEFAULT_APK_FILE_NAME = "financial-tracker-update.apk";
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final int MAX_REDIRECTS = 10;
    private static final int BUFFER_SIZE = 16384;
    private static final long PROGRESS_EMIT_INTERVAL_MS = 150L;

    private final ExecutorService downloadExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean isDownloading = new AtomicBoolean(false);
    private volatile String lastDownloadedFilePath;

    @Override
    protected void handleOnDestroy() {
        downloadExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String rawUrl = call.getString("url");
        if (TextUtils.isEmpty(rawUrl) || !isHttpOrHttpsUrl(rawUrl.trim())) {
            call.reject("Invalid APK download URL.");
            return;
        }

        if (!isDownloading.compareAndSet(false, true)) {
            call.reject("An update download is already in progress.");
            return;
        }

        final String downloadUrl = rawUrl.trim();
        final String safeFileName = sanitizeApkFileName(call.getString("fileName"));
        final Context appContext = getContext().getApplicationContext();

        downloadExecutor.execute(() -> {
            HttpURLConnection connection = null;
            File partFile = null;
            try {
                File cacheDir = resolveCacheDir(appContext);
                if (cacheDir == null || (!cacheDir.exists() && !cacheDir.mkdirs())) {
                    call.reject("Unable to access app cache directory.");
                    return;
                }

                File targetFile = new File(cacheDir, safeFileName);
                partFile = new File(cacheDir, safeFileName + ".part");
                if (partFile.exists() && !partFile.delete()) {
                    call.reject("Unable to prepare temporary download file.");
                    return;
                }

                connection = openConnectionFollowingRedirects(downloadUrl);
                int statusCode = connection.getResponseCode();
                if (statusCode < 200 || statusCode >= 300) {
                    call.reject("Download failed with HTTP status " + statusCode);
                    return;
                }

                long contentLength = connection.getContentLengthLong();
                long totalBytes = contentLength > 0 ? contentLength : 0L;
                emitProgress(0, 0L, totalBytes);

                long bytesDownloaded = 0L;
                long lastEmitAt = SystemClock.elapsedRealtime();

                try (
                    InputStream input = new BufferedInputStream(connection.getInputStream());
                    FileOutputStream output = new FileOutputStream(partFile)
                ) {
                    byte[] buffer = new byte[BUFFER_SIZE];
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        output.write(buffer, 0, read);
                        bytesDownloaded += read;

                        long now = SystemClock.elapsedRealtime();
                        if (now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
                            int percent = calculatePercent(bytesDownloaded, totalBytes);
                            emitProgress(percent, bytesDownloaded, totalBytes);
                            lastEmitAt = now;
                        }
                    }
                    output.flush();
                }

                if (bytesDownloaded <= 0L || !partFile.exists() || partFile.length() <= 0L) {
                    call.reject("Downloaded APK file is empty.");
                    return;
                }

                if (targetFile.exists() && !targetFile.delete()) {
                    call.reject("Unable to replace previous downloaded APK.");
                    return;
                }

                if (!partFile.renameTo(targetFile)) {
                    call.reject("Unable to finalize downloaded APK file.");
                    return;
                }

                long finalTotalBytes = totalBytes > 0L ? totalBytes : bytesDownloaded;
                lastDownloadedFilePath = targetFile.getAbsolutePath();
                emitProgress(100, bytesDownloaded, finalTotalBytes);

                JSObject result = triggerApkInstall(appContext, targetFile);
                call.resolve(result);
            } catch (Exception ex) {
                if (partFile != null && partFile.exists()) {
                    // Best-effort cleanup of incomplete download.
                    partFile.delete();
                }
                String message = ex.getMessage();
                call.reject(
                    TextUtils.isEmpty(message) ? "Failed to download APK update." : message,
                    ex
                );
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
                isDownloading.set(false);
            }
        });
    }

    @PluginMethod
    public void installDownloadedApk(PluginCall call) {
        Context appContext = getContext().getApplicationContext();
        File apkFile = resolveExistingApkFile(appContext, call.getString("filePath"));
        if (apkFile == null) {
            call.reject("APK_NOT_FOUND", "Downloaded APK file was not found.");
            return;
        }

        try {
            JSObject result = triggerApkInstall(appContext, apkFile);
            call.resolve(result);
        } catch (Exception ex) {
            String message = ex.getMessage();
            call.reject(
                TextUtils.isEmpty(message) ? "Unable to launch Android package installer." : message,
                ex
            );
        }
    }

    private void emitProgress(int percent, long bytesDownloaded, long totalBytes) {
        if (getBridge() == null) {
            return;
        }
        JSObject data = new JSObject();
        data.put("percent", percent);
        data.put("bytesDownloaded", bytesDownloaded);
        data.put("totalBytes", totalBytes);
        notifyListeners("apkDownloadProgress", data);
    }

    private JSObject triggerApkInstall(Context context, File apkFile) {
        String filePath = apkFile.getAbsolutePath();
        JSObject result = new JSObject();
        result.put("filePath", filePath);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent permissionIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())
            );
            permissionIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(permissionIntent);
            result.put("status", "permission_required");
            return result;
        }

        Uri apkUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );

        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        installIntent.setClipData(ClipData.newRawUri("", apkUri));
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(installIntent);

        result.put("status", "installing");
        return result;
    }

    private HttpURLConnection openConnectionFollowingRedirects(String initialUrl) throws IOException {
        URL currentUrl = new URL(initialUrl);
        for (int redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
            HttpURLConnection conn = (HttpURLConnection) currentUrl.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/octet-stream, application/vnd.android.package-archive, */*");
            conn.setRequestProperty("Accept-Encoding", "identity");
            conn.setRequestProperty("User-Agent", "FinancialTracker-Android-Updater");

            int code = conn.getResponseCode();
            if (isRedirectCode(code)) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (TextUtils.isEmpty(location)) {
                    throw new IOException("Redirect response missing Location header.");
                }
                URL nextUrl = new URL(currentUrl, location);
                if (!isHttpOrHttpsUrl(nextUrl.toString())) {
                    throw new IOException("Unsupported redirect URL scheme: " + nextUrl.getProtocol());
                }
                currentUrl = nextUrl;
                continue;
            }
            return conn;
        }
        throw new IOException("Too many HTTP redirects while downloading APK.");
    }

    private File resolveExistingApkFile(Context context, String requestedPath) {
        if (!TextUtils.isEmpty(requestedPath)) {
            File candidate = new File(requestedPath);
            if (isSafeCachedApk(context, candidate)) {
                return candidate;
            }
        }

        if (!TextUtils.isEmpty(lastDownloadedFilePath)) {
            File candidate = new File(lastDownloadedFilePath);
            if (isSafeCachedApk(context, candidate)) {
                return candidate;
            }
        }

        File externalCache = context.getExternalCacheDir();
        if (externalCache != null) {
            File fallback = new File(externalCache, DEFAULT_APK_FILE_NAME);
            if (isSafeCachedApk(context, fallback)) {
                return fallback;
            }
        }

        File internalCache = context.getCacheDir();
        if (internalCache != null) {
            File fallback = new File(internalCache, DEFAULT_APK_FILE_NAME);
            if (isSafeCachedApk(context, fallback)) {
                return fallback;
            }
        }

        return null;
    }

    private static boolean isSafeCachedApk(Context context, File file) {
        if (file == null || !file.isFile() || file.length() <= 0L) {
            return false;
        }
        try {
            String canonicalFile = file.getCanonicalPath();
            return isInsideDirectory(canonicalFile, context.getExternalCacheDir())
                || isInsideDirectory(canonicalFile, context.getCacheDir());
        } catch (IOException ignored) {
            return false;
        }
    }

    private static boolean isInsideDirectory(String canonicalFilePath, File dir) throws IOException {
        if (dir == null) {
            return false;
        }
        String canonicalDir = dir.getCanonicalPath();
        if (!canonicalDir.endsWith(File.separator)) {
            canonicalDir = canonicalDir + File.separator;
        }
        return canonicalFilePath.startsWith(canonicalDir);
    }

    private static File resolveCacheDir(Context context) {
        File externalCache = context.getExternalCacheDir();
        if (externalCache != null) {
            return externalCache;
        }
        return context.getCacheDir();
    }

    private static boolean isRedirectCode(int statusCode) {
        return statusCode == HttpURLConnection.HTTP_MOVED_PERM
            || statusCode == HttpURLConnection.HTTP_MOVED_TEMP
            || statusCode == HttpURLConnection.HTTP_SEE_OTHER
            || statusCode == 307
            || statusCode == 308;
    }

    private static boolean isHttpOrHttpsUrl(String url) {
        String lower = url.toLowerCase(Locale.ROOT);
        return lower.startsWith("https://") || lower.startsWith("http://");
    }

    private static String sanitizeApkFileName(String rawFileName) {
        if (TextUtils.isEmpty(rawFileName)) {
            return DEFAULT_APK_FILE_NAME;
        }
        String baseName = new File(rawFileName.trim()).getName();
        String sanitized = baseName.replaceAll("[^A-Za-z0-9._-]", "_");
        if (sanitized.isEmpty() || ".".equals(sanitized) || "..".equals(sanitized)) {
            return DEFAULT_APK_FILE_NAME;
        }
        if (!sanitized.toLowerCase(Locale.ROOT).endsWith(".apk")) {
            sanitized = sanitized + ".apk";
        }
        return sanitized;
    }

    private static int calculatePercent(long bytesDownloaded, long totalBytes) {
        if (totalBytes <= 0L) {
            return 0;
        }
        int pct = (int) ((bytesDownloaded * 100L) / totalBytes);
        return Math.max(0, Math.min(100, pct));
    }
}
