package dev.pistudio.remote;

import android.app.Activity;
import android.content.Context;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** 首次连接：填地址 + 配对码，或者从相册里的二维码识别。 */
public class ConnectScreen {
    public interface Listener {
        void onConnect(String baseUrl, String code);

        void onScan();
    }

    private final Activity activity;
    private final Listener listener;
    private final ScrollView root;
    private final EditText urlInput;
    private final EditText codeInput;
    private final TextView error;
    private final TextView connectButton;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean busy;
    private Runnable pending;

    public ConnectScreen(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;

        root = new ScrollView(activity);
        root.setBackgroundColor(Ui.BG);
        root.setFillViewport(true);

        LinearLayout body = Ui.column(activity);
        body.setPadding(Ui.dp(activity, 26), Ui.dp(activity, 46), Ui.dp(activity, 26), Ui.dp(activity, 30));
        root.addView(body, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

        LinearLayout brand = Ui.row(activity);
        brand.addView(Ui.badge(activity, "π", 15f, 0xFFFFFFFF, Ui.BRAND, 9f, 28));
        TextView name = Ui.text(activity, "PI STUDIO", 12f, Ui.BRAND, true);
        name.setLetterSpacing(0.16f);
        Ui.m(activity, name, 10, 0, 0, 0);
        brand.addView(name);
        body.addView(brand);

        TextView title = Ui.text(activity, "连接你的电脑", 26f, Ui.INK, true);
        Ui.m(activity, title, 0, 24, 0, 0);
        body.addView(title);

        TextView sub = Ui.text(activity,
                "pi 在电脑上跑，手机负责遥控。配对一次之后，这台设备会被记住。",
                13.5f, Ui.INK2, false);
        sub.setLineSpacing(Ui.dpf(activity, 5f), 1f);
        Ui.m(activity, sub, 0, 10, 0, 0);
        body.addView(sub);

        body.addView(label("服务器地址"));
        urlInput = field("http://abcd.frp-end.com:1234", InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_VARIATION_URI, false);
        body.addView(urlInput);

        TextView urlHint = Ui.text(activity,
                "推荐樱花 frp：地址固定，重启也不变。免费隧道多为明文 http，地址照电脑上显示的原样填。",
                11.5f, Ui.INK3, false);
        urlHint.setLineSpacing(Ui.dpf(activity, 3f), 1f);
        Ui.m(activity, urlHint, 0, 7, 0, 0);
        body.addView(urlHint);

        body.addView(label("配对码"));
        codeInput = field("电脑上显示的配对码", InputType.TYPE_CLASS_NUMBER, true);
        codeInput.setLetterSpacing(0.22f);
        codeInput.setFilters(new InputFilter[] { new InputFilter.LengthFilter(8) });
        body.addView(codeInput);

        error = Ui.text(activity, "", 12.5f, Ui.DANGER, false);
        error.setVisibility(View.GONE);
        Ui.m(activity, error, 0, 12, 0, 0);
        body.addView(error);

        connectButton = button("连接并配对", true);
        Ui.m(activity, connectButton, 0, 22, 0, 0);
        body.addView(connectButton);
        connectButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                submit();
            }
        });

        TextView scan = button("从相册识别二维码", false);
        Ui.m(activity, scan, 0, 10, 0, 0);
        body.addView(scan);
        scan.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                listener.onScan();
            }
        });

        TextView foot = Ui.text(activity,
                "地址来自电脑端「设置 → 手机接入」的二维码或公开地址。二维码里的配对码会自动填好。"
                        + "如果提示证书问题，说明这条隧道是明文的，选「改用 http 重试」即可。",
                12f, Ui.INK3, false);
        foot.setLineSpacing(Ui.dpf(activity, 4f), 1f);
        Ui.m(activity, foot, 0, 20, 0, 0);
        body.addView(foot);

        codeInput.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable s) {
                error.setVisibility(View.GONE);
                String digits = s.toString().replaceAll("[^0-9]", "");
                if (!digits.equals(s.toString())) {
                    codeInput.setText(digits);
                    codeInput.setSelection(digits.length());
                    return;
                }
                if (pending != null) handler.removeCallbacks(pending);
                if (digits.length() == 8 && !busy && !urlInput.getText().toString().trim().isEmpty()) {
                    pending = new Runnable() {
                        @Override
                        public void run() {
                            submit();
                        }
                    };
                    handler.postDelayed(pending, 320);
                }
            }
        });

        codeInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView view, int actionId, android.view.KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_DONE || actionId == EditorInfo.IME_ACTION_GO) {
                    submit();
                    return true;
                }
                return false;
            }
        });
        urlInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView view, int actionId, android.view.KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_NEXT) {
                    codeInput.requestFocus();
                    return true;
                }
                return false;
            }
        });
    }

    public View view() {
        return root;
    }

    private TextView label(String text) {
        TextView view = Ui.text(activity, text, 12f, Ui.INK2, false);
        view.setLetterSpacing(0.04f);
        Ui.m(activity, view, 0, 18, 0, 7);
        return view;
    }

    private EditText field(String hint, int inputType, boolean numeric) {
        EditText input = new EditText(activity);
        input.setHint(hint);
        input.setHintTextColor(Ui.INK3);
        input.setTextColor(Ui.INK);
        input.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, numeric ? 17f : 15f);
        input.setSingleLine(true);
        input.setInputType(inputType);
        input.setImeOptions(numeric
                ? EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_EXTRACT_UI
                : EditorInfo.IME_ACTION_NEXT);
        input.setBackground(Ui.stroke(Ui.SURFACE, Ui.dpf(activity, 13), Ui.LINE, Math.max(1, Ui.dp(activity, 1))));
        input.setPadding(Ui.dp(activity, 15), 0, Ui.dp(activity, 15), 0);
        input.setLayoutParams(new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(activity, 52)));
        input.setIncludeFontPadding(false);
        input.setGravity(Gravity.CENTER_VERTICAL);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        return input;
    }

    private TextView button(String text, boolean primary) {
        TextView view = Ui.text(activity, text, 15f, primary ? 0xFFFFFFFF : Ui.INK, false);
        view.setGravity(Gravity.CENTER);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setLayoutParams(new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(activity, 52)));
        view.setClickable(true);
        view.setFocusable(true);
        if (primary) {
            view.setBackground(Ui.pressable(Ui.solid(Ui.BRAND, Ui.dpf(activity, 14)), 0x33FFFFFF));
        } else {
            view.setBackground(Ui.pressable(
                    Ui.stroke(Ui.SURFACE, Ui.dpf(activity, 14), Ui.LINE, Math.max(1, Ui.dp(activity, 1))),
                    Ui.BRAND_PRESS));
        }
        return view;
    }

    private void submit() {
        if (busy) return;
        String rawUrl = urlInput.getText().toString().trim();
        String code = codeInput.getText().toString().replaceAll("[^0-9]", "");
        if (rawUrl.isEmpty()) {
            setError("先填服务器地址，例如 http://abcd.frp-end.com:1234");
            urlInput.requestFocus();
            return;
        }
        if (code.length() < 6) {
            setError("配对码不够长，看电脑「设置 → 手机接入」上显示的那串数字");
            codeInput.requestFocus();
            return;
        }
        hideKeyboard();
        listener.onConnect(rawUrl, code);
    }

    private void hideKeyboard() {
        View focused = activity.getCurrentFocus();
        if (focused == null) return;
        InputMethodManager manager = (InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
        if (manager != null) manager.hideSoftInputFromWindow(focused.getWindowToken(), 0);
    }

    public void setUrl(String url) {
        if (url == null) return;
        urlInput.setText(url);
        urlInput.setSelection(urlInput.getText().length());
    }

    public String url() {
        return urlInput.getText().toString().trim();
    }

    public String code() {
        return codeInput.getText().toString().replaceAll("[^0-9]", "");
    }

    public void setCode(String code) {
        if (code == null) return;
        codeInput.setText(code.replaceAll("[^0-9]", ""));
        codeInput.setSelection(codeInput.getText().length());
    }

    public void setError(String message) {
        if (message == null || message.isEmpty()) {
            error.setVisibility(View.GONE);
            return;
        }
        error.setText(message);
        error.setVisibility(View.VISIBLE);
    }

    public void setBusy(boolean value) {
        busy = value;
        connectButton.setEnabled(!value);
        connectButton.setText(value ? "正在连接…" : "连接并配对");
        connectButton.setAlpha(value ? 0.6f : 1f);
    }

    public void focusCode() {
        codeInput.requestFocus();
        InputMethodManager manager = (InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
        if (manager != null) manager.showSoftInput(codeInput, InputMethodManager.SHOW_IMPLICIT);
    }

    public void reset() {
        setBusy(false);
        codeInput.setText("");
        setError(null);
    }

    public void dispose() {
        if (pending != null) handler.removeCallbacks(pending);
    }
}
