package dev.pistudio.remote;

import android.content.ContentResolver;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.LruCache;
import android.widget.ImageView;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 消息图片的异步加载与发送前的压缩编码。 */
public final class ImageLoader {
    private static final int MEMORY = 24 * 1024 * 1024;
    private static final int MAX_DOWNLOAD = 16 * 1024 * 1024;
    private static final int MAX_UPLOAD_EDGE = 1600;

    private static final LruCache<String, Bitmap> CACHE = new LruCache<String, Bitmap>(MEMORY) {
        @Override
        protected int sizeOf(String key, Bitmap value) {
            return value.getAllocationByteCount();
        }
    };
    private static final ExecutorService POOL = Executors.newFixedThreadPool(4);
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Api api;

    private ImageLoader() {}

    public static void attach(Api value) {
        api = value;
    }

    public static void clear() {
        CACHE.evictAll();
    }

    public static void load(final String path, final ImageView view, final int targetPx) {
        if (path == null || path.isEmpty()) {
            view.setImageDrawable(null);
            view.setTag(null);
            return;
        }
        final String key = path + "#" + targetPx;
        Bitmap cached = CACHE.get(key);
        if (cached != null) {
            view.setTag(key);
            view.setImageBitmap(cached);
            return;
        }
        view.setTag(key);
        view.setImageDrawable(null);
        final Api client = api;
        if (client == null) return;
        POOL.execute(new Runnable() {
            @Override
            public void run() {
                Bitmap bitmap = null;
                try {
                    byte[] bytes = client.fetch(path, MAX_DOWNLOAD);
                    bitmap = decode(bytes, targetPx);
                } catch (Exception ignored) {
                    // 图片失败就留空，不打断消息阅读
                }
                final Bitmap result = bitmap;
                if (result == null) return;
                CACHE.put(key, result);
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        if (key.equals(view.getTag())) view.setImageBitmap(result);
                    }
                });
            }
        });
    }

    /** 本地相册 Uri 的缩略预览：按目标尺寸采样，避免整张大图进内存。 */
    public static void loadUri(final Context context, final Uri uri, final ImageView view, final int targetPx) {
        if (uri == null) {
            view.setImageDrawable(null);
            return;
        }
        final String tag = "uri:" + uri;
        view.setTag(tag);
        view.setImageDrawable(null);
        final Context app = context.getApplicationContext();
        POOL.execute(new Runnable() {
            @Override
            public void run() {
                final Bitmap bitmap = decodeUri(app, uri, targetPx);
                if (bitmap == null) return;
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        if (tag.equals(view.getTag())) view.setImageBitmap(bitmap);
                    }
                });
            }
        });
    }

    private static Bitmap decodeUri(Context context, Uri uri, int targetPx) {
        try {
            ContentResolver resolver = context.getContentResolver();
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            InputStream stream = resolver.openInputStream(uri);
            if (stream == null) return null;
            BitmapFactory.decodeStream(stream, null, bounds);
            stream.close();
            int longest = Math.max(bounds.outWidth, bounds.outHeight);
            if (longest <= 0) return null;
            int sample = 1;
            while (longest / (sample * 2) >= targetPx && sample < 8) sample *= 2;
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = sample;
            options.inPreferredConfig = Bitmap.Config.ARGB_8888;
            stream = resolver.openInputStream(uri);
            if (stream == null) return null;
            Bitmap bitmap = BitmapFactory.decodeStream(stream, null, options);
            stream.close();
            return bitmap;
        } catch (Exception error) {
            return null;
        } catch (OutOfMemoryError error) {
            return null;
        }
    }

    private static Bitmap decode(byte[] bytes, int targetPx) {        if (bytes == null || bytes.length == 0) return null;
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        int width = bounds.outWidth;
        int height = bounds.outHeight;
        if (width <= 0 || height <= 0) return null;
        int sample = 1;
        int longest = Math.max(width, height);
        while (longest / (sample * 2) >= targetPx && sample < 8) sample *= 2;
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = sample;
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        try {
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        } catch (OutOfMemoryError error) {
            return null;
        }
    }

    /** 相册图片 → JPEG base64，最长边压到 1600，顺手摆正 EXIF 方向。 */
    public static String[] encode(Context context, Uri uri) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        byte[] raw;
        InputStream stream = resolver.openInputStream(uri);
        if (stream == null) throw new Exception("读不到这张图片");
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int count;
            int total = 0;
            while ((count = stream.read(buffer)) >= 0) {
                total += count;
                if (total > 32 * 1024 * 1024) throw new Exception("图片太大（超过 32MB）");
                out.write(buffer, 0, count);
            }
            raw = out.toByteArray();
        } finally {
            stream.close();
        }

        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(raw, 0, raw.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new Exception("无法识别这张图片");
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_UPLOAD_EDGE) sample *= 2;
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = sample;
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap bitmap = BitmapFactory.decodeByteArray(raw, 0, raw.length, options);
        if (bitmap == null) throw new Exception("无法解码这张图片");

        int orientation = orientationOf(resolver, uri);
        if (orientation != 0) {
            Matrix matrix = new Matrix();
            matrix.postRotate(orientation);
            Bitmap rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
            if (rotated != bitmap) bitmap.recycle();
            bitmap = rotated;
        }

        bitmap = shrink(bitmap, MAX_UPLOAD_EDGE);
        int width = bitmap.getWidth();
        int height = bitmap.getHeight();
        Bitmap flat = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(flat);
        canvas.drawColor(Color.WHITE);
        canvas.drawBitmap(bitmap, 0, 0, null);
        if (bitmap != flat) bitmap.recycle();

        ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
        flat.compress(Bitmap.CompressFormat.JPEG, 84, jpeg);
        flat.recycle();
        return new String[] { "image/jpeg", Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP) };
    }

    private static Bitmap shrink(Bitmap source, int maxEdge) {
        int width = source.getWidth();
        int height = source.getHeight();
        int longest = Math.max(width, height);
        if (longest <= maxEdge) return source;
        float scale = maxEdge / (float) longest;
        int targetW = Math.max(1, Math.round(width * scale));
        int targetH = Math.max(1, Math.round(height * scale));
        Bitmap scaled = Bitmap.createScaledBitmap(source, targetW, targetH, true);
        if (scaled != source) source.recycle();
        return scaled;
    }

    private static int orientationOf(ContentResolver resolver, Uri uri) {
        try {
            InputStream stream = resolver.openInputStream(uri);
            if (stream == null) return 0;
            try {
                ExifInterface exif = new ExifInterface(stream);
                int value = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                if (value == ExifInterface.ORIENTATION_ROTATE_90) return 90;
                if (value == ExifInterface.ORIENTATION_ROTATE_180) return 180;
                if (value == ExifInterface.ORIENTATION_ROTATE_270) return 270;
            } finally {
                stream.close();
            }
        } catch (Exception ignored) {
            // 没有 EXIF 就按原样处理
        }
        return 0;
    }
}
