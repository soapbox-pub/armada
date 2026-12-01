package buzz.armada.app;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;

/**
 * Initials on a disc: the round placeholder the app draws for a community or a
 * person with no picture, for the icons the system paints (conversation and
 * Direct Share shortcuts), where an icon-less shortcut shows as a blank.
 */
final class Monogram {
    /** The rail's monogram colours (`bg-muted`, `text-success`). */
    static final int BG = 0xFF2B2433;
    static final int FG = 0xFF22C55E;

    private Monogram() {}

    /** Up to two code points of {@code initials}, upper-cased; "#" when blank. */
    static String normalize(String initials) {
        String s = initials != null ? initials.trim() : "";
        if (s.isEmpty()) return "#";
        int end = s.offsetByCodePoints(0, Math.min(2, s.codePointCount(0, s.length())));
        return s.substring(0, end).toUpperCase(java.util.Locale.ROOT);
    }

    static Bitmap draw(String initials, int px) {
        String text = normalize(initials);
        Bitmap b = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(BG);
        c.drawCircle(px / 2f, px / 2f, px / 2f, p);
        p.setColor(FG);
        p.setTextSize(px * (text.codePointCount(0, text.length()) > 1 ? 0.32f : 0.42f));
        p.setTypeface(Typeface.DEFAULT_BOLD);
        p.setTextAlign(Paint.Align.CENTER);
        Paint.FontMetrics m = p.getFontMetrics();
        c.drawText(text, px / 2f, px / 2f - (m.ascent + m.descent) / 2f, p);
        return b;
    }
}
