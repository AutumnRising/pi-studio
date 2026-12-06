package dev.pistudio.remote;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** 服务端返回结构在手机端的镜像，外加一组展示用的格式化。 */
public final class Data {
    private Data() {}

    public static class Pane {
        public String id = "";
        public String title = "未命名对话";
        public String projectName = "";
        public String projectPath = "";
        public String status = "idle";
        public String model;
        public String sessionFile;
        public boolean streaming;
        public long updatedAt;
    }

    public static class Session {
        public String id = "";
        public String file = "";
        public String cwd = "";
        public String title = "未命名会话";
        public String model;
        public String preview = "";
        public long updatedAt;
        public int messageCount;
    }

    public static class Project {
        public String id = "";
        public String name = "";
        public String path = "";
        public boolean archived;
    }

    public static class Tool {
        public String id = "";
        public String name = "tool";
        public String status = "running";

        public Tool() {}

        public Tool(String id, String name, String status) {
            this.id = id;
            this.name = name;
            this.status = status;
        }
    }

    public static class Msg {
        public String id = "";
        public String role = "assistant";
        public String text = "";
        public String thinking;
        public String noteKind;
        public final List<Tool> tools = new ArrayList<>();
        public final List<String> images = new ArrayList<>();
        public long timestamp;
        public boolean hasUsage;
        public int input;
        public int output;
        public double cost;
        /** 渲染缓存：同一段文本不必每次重新解析 Markdown */
        public CharSequence rendered;
        public String renderedFrom;
    }

    public static class Live {
        public String text = "";
        public String thinking = "";
        public final List<Tool> tools = new ArrayList<>();
        public boolean streaming;

        public boolean hasContent() {
            return !text.isEmpty() || !thinking.isEmpty() || !tools.isEmpty();
        }
    }

    public static class UiReq {
        public String id = "";
        public String paneId = "";
        public String method = "confirm";
        public String title = "需要你的确认";
        public String message = "";
        public String placeholder = "";
        public String prefill = "";
        public final List<String> options = new ArrayList<>();
    }

    /** 一个可选的模型：key 是 provider/modelId，切换时原样回传 */
    public static class ModelOption {
        public String key = "";
        public String name = "";
        public String provider = "";
        public boolean reasoning;
    }

    /** 某个对话当前的模型、可选模型与可用思考等级（都来自 pi 自己） */
    public static class PaneModel {
        public String paneId = "";
        public String title = "";
        public String model = "";
        public String thinking = "";
        public final List<String> levels = new ArrayList<>();
        public final List<ModelOption> models = new ArrayList<>();
    }

    public static class CapItem {
        public String kind = "skill";
        public String id = "";
        public String name = "";
        public String detail = "";
        public String scope = "user";
        public boolean enabled;
    }

    public static class Caps {
        public boolean skills = true;
        public boolean plugins = true;
        public boolean mcp = true;
        public String projectPath = "";
        public final List<CapItem> items = new ArrayList<>();
    }

    public static class UsageDay {
        public String date = "";
        public long tokens;
        public double cost;
    }

    // ---- 解析 ----

    public static Pane pane(JSONObject object) {
        Pane pane = new Pane();
        pane.id = object.optString("id", "");
        String title = object.optString("title", "").trim();
        if (!title.isEmpty()) pane.title = title;
        pane.projectName = object.optString("projectName", "");
        pane.projectPath = object.optString("projectPath", "");
        pane.status = object.optString("status", "idle");
        pane.model = emptyToNull(object.optString("model", ""));
        pane.sessionFile = emptyToNull(object.optString("sessionFile", ""));
        pane.streaming = object.optBoolean("streaming", false);
        pane.updatedAt = object.optLong("updatedAt", 0);
        return pane;
    }

    public static List<Pane> panes(JSONArray array) {
        List<Pane> out = new ArrayList<>();
        if (array == null) return out;
        for (int i = 0; i < array.length(); i += 1) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) continue;
            Pane pane = pane(item);
            if (!pane.id.isEmpty()) out.add(pane);
        }
        return out;
    }

    public static Session session(JSONObject object) {
        Session session = new Session();
        session.id = object.optString("id", "");
        session.file = object.optString("file", "");
        session.cwd = object.optString("cwd", "");
        String title = object.optString("title", "").trim();
        if (!title.isEmpty()) session.title = title;
        session.model = emptyToNull(object.optString("model", ""));
        session.preview = cleanup(object.optString("preview", ""));
        session.updatedAt = object.optLong("updatedAt", 0);
        session.messageCount = object.optInt("messageCount", 0);
        return session;
    }

    public static List<Session> sessions(JSONArray array) {
        List<Session> out = new ArrayList<>();
        if (array == null) return out;
        for (int i = 0; i < array.length(); i += 1) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) continue;
            Session session = session(item);
            if (!session.file.isEmpty()) out.add(session);
        }
        return out;
    }

    public static List<Project> projects(JSONArray array) {
        List<Project> out = new ArrayList<>();
        if (array == null) return out;
        for (int i = 0; i < array.length(); i += 1) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) continue;
            Project project = new Project();
            project.id = item.optString("id", "");
            project.name = item.optString("name", "");
            project.path = item.optString("path", "");
            project.archived = item.optBoolean("archived", false);
            if (project.name.isEmpty()) project.name = baseName(project.path);
            if (!project.id.isEmpty() || !project.path.isEmpty()) out.add(project);
        }
        return out;
    }

    public static Msg message(JSONObject object) {
        Msg message = new Msg();
        message.id = object.optString("id", "");
        message.role = object.optString("role", "assistant");
        message.text = object.optString("text", "");
        message.thinking = emptyToNull(object.optString("thinking", ""));
        message.noteKind = emptyToNull(object.optString("noteKind", ""));
        message.timestamp = object.optLong("timestamp", 0);

        JSONArray tools = object.optJSONArray("tools");
        if (tools != null) {
            for (int i = 0; i < tools.length(); i += 1) {
                JSONObject tool = tools.optJSONObject(i);
                if (tool == null) continue;
                message.tools.add(new Tool(
                        tool.optString("id", ""),
                        tool.optString("name", "tool"),
                        tool.optString("status", "running")));
            }
        }

        JSONArray images = object.optJSONArray("images");
        if (images != null) {
            for (int i = 0; i < images.length(); i += 1) {
                String url = images.optString(i, "");
                if (!url.isEmpty()) message.images.add(url);
            }
        }

        JSONObject usage = object.optJSONObject("usage");
        if (usage != null) {
            message.hasUsage = true;
            message.input = usage.optInt("input", 0);
            message.output = usage.optInt("output", 0);
            message.cost = usage.optDouble("cost", 0);
        }
        return message;
    }

    public static List<Msg> messages(JSONArray array) {
        List<Msg> out = new ArrayList<>();
        if (array == null) return out;
        for (int i = 0; i < array.length(); i += 1) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) continue;
            Msg message = message(item);
            if (message.role.equals("note") && message.text.trim().isEmpty() && message.images.isEmpty()) continue;
            out.add(message);
        }
        return out;
    }

    public static Live live(JSONObject object) {
        Live live = new Live();
        live.text = object.optString("text", "");
        live.thinking = object.optString("thinking", "");
        live.streaming = object.optBoolean("streaming", false);
        JSONArray tools = object.optJSONArray("tools");
        if (tools != null) {
            for (int i = 0; i < tools.length(); i += 1) {
                JSONObject tool = tools.optJSONObject(i);
                if (tool == null) continue;
                live.tools.add(new Tool(
                        tool.optString("id", ""),
                        tool.optString("name", "tool"),
                        "running"));
            }
        }
        return live;
    }

    public static UiReq uiRequest(JSONObject envelope) {
        UiReq request = new UiReq();
        request.paneId = envelope.optString("paneId", "");
        JSONObject body = envelope.optJSONObject("request");
        if (body == null) body = new JSONObject();
        request.id = body.optString("id", "");
        request.method = body.optString("method", "confirm");
        String title = body.optString("title", "").trim();
        if (!title.isEmpty()) request.title = title;
        request.message = body.optString("message", "");
        request.placeholder = body.optString("placeholder", "");
        request.prefill = body.optString("prefill", "");
        JSONArray options = body.optJSONArray("options");
        if (options != null) {
            for (int i = 0; i < options.length(); i += 1) {
                String option = options.optString(i, "");
                if (!option.isEmpty()) request.options.add(option);
            }
        }
        return request;
    }

    // ---- 格式化 ----

    public static String baseName(String path) {
        if (path == null) return "";
        String text = path.replace('\\', '/');
        while (text.endsWith("/")) text = text.substring(0, text.length() - 1);
        int at = text.lastIndexOf('/');
        return at >= 0 ? text.substring(at + 1) : text;
    }

    public static String relTime(long timestamp) {
        if (timestamp <= 0) return "";
        long now = System.currentTimeMillis();
        long diff = now - timestamp;
        if (diff < 0) return clock(timestamp);
        if (diff < 60_000L) return "刚刚";
        if (diff < 3_600_000L) return (diff / 60_000L) + " 分钟前";

        Calendar today = Calendar.getInstance();
        Calendar target = Calendar.getInstance();
        target.setTimeInMillis(timestamp);
        if (sameDay(today, target)) return "今天 " + clock(timestamp);

        Calendar yesterday = Calendar.getInstance();
        yesterday.add(Calendar.DAY_OF_YEAR, -1);
        if (sameDay(yesterday, target)) return "昨天 " + clock(timestamp);

        if (today.get(Calendar.YEAR) == target.get(Calendar.YEAR)) {
            return new SimpleDateFormat("M 月 d 日", Locale.CHINA).format(new Date(timestamp));
        }
        return new SimpleDateFormat("yyyy 年 M 月 d 日", Locale.CHINA).format(new Date(timestamp));
    }

    private static boolean sameDay(Calendar a, Calendar b) {
        return a.get(Calendar.YEAR) == b.get(Calendar.YEAR)
                && a.get(Calendar.DAY_OF_YEAR) == b.get(Calendar.DAY_OF_YEAR);
    }

    public static String clock(long timestamp) {
        if (timestamp <= 0) return "";
        return new SimpleDateFormat("HH:mm", Locale.CHINA).format(new Date(timestamp));
    }

    public static String tokens(int value) {
        if (value < 1000) return String.valueOf(value);
        if (value < 1_000_000) return trim(value / 1000d) + "k";
        return trim(value / 1_000_000d) + "M";
    }

    private static String trim(double value) {
        if (value >= 100) return String.valueOf(Math.round(value));
        String text = String.format(Locale.ROOT, "%.1f", value);
        return text.endsWith(".0") ? text.substring(0, text.length() - 2) : text;
    }

    public static String money(double value) {
        if (value <= 0) return "";
        if (value < 0.01) return "$" + String.format(Locale.ROOT, "%.4f", value);
        return "$" + String.format(Locale.ROOT, "%.3f", value);
    }

    public static String cleanup(String value) {
        if (value == null) return "";
        String text = value.replace("\r", " ").replace("\n", " ");
        text = text.replaceAll("\\s+", " ").trim();
        return text.length() > 160 ? text.substring(0, 160) + "…" : text;
    }

    private static String emptyToNull(String value) {
        return value == null || value.trim().isEmpty() ? null : value.trim();
    }

    // ---- 管理面（第一批）----

    public static PaneModel paneModel(JSONObject object) {
        PaneModel out = new PaneModel();
        out.paneId = object.optString("paneId", "");
        out.title = object.optString("title", "");
        out.model = object.optString("model", "");
        out.thinking = object.optString("thinking", "");
        JSONArray levels = object.optJSONArray("levels");
        if (levels != null) {
            for (int i = 0; i < levels.length(); i += 1) {
                String level = levels.optString(i, "");
                if (!level.isEmpty()) out.levels.add(level);
            }
        }
        JSONArray models = object.optJSONArray("models");
        if (models != null) {
            for (int i = 0; i < models.length(); i += 1) {
                JSONObject item = models.optJSONObject(i);
                if (item == null) continue;
                ModelOption option = new ModelOption();
                option.key = item.optString("key", "");
                option.name = item.optString("name", option.key);
                option.provider = item.optString("provider", "");
                option.reasoning = item.optBoolean("reasoning", false);
                if (!option.key.isEmpty()) out.models.add(option);
            }
        }
        return out;
    }

    public static Caps caps(JSONObject object) {
        Caps out = new Caps();
        JSONObject categories = object.optJSONObject("categories");
        if (categories != null) {
            out.skills = categories.optBoolean("skills", true);
            out.plugins = categories.optBoolean("plugins", true);
            out.mcp = categories.optBoolean("mcp", true);
        }
        out.projectPath = object.optString("projectPath", "");
        JSONArray items = object.optJSONArray("items");
        if (items != null) {
            for (int i = 0; i < items.length(); i += 1) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                CapItem cap = new CapItem();
                cap.kind = item.optString("kind", "skill");
                cap.id = item.optString("id", "");
                cap.name = item.optString("name", "");
                cap.detail = item.optString("detail", "");
                cap.scope = item.optString("scope", "user");
                cap.enabled = item.optBoolean("enabled", false);
                if (!cap.id.isEmpty()) out.items.add(cap);
            }
        }
        return out;
    }

    public static List<UsageDay> usage(JSONObject object) {
        List<UsageDay> out = new ArrayList<>();
        JSONArray points = object.optJSONArray("points");
        if (points == null) return out;
        for (int i = 0; i < points.length(); i += 1) {
            JSONObject item = points.optJSONObject(i);
            if (item == null) continue;
            UsageDay day = new UsageDay();
            day.date = item.optString("date", "");
            day.tokens = item.optLong("tokens", 0);
            day.cost = item.optDouble("cost", 0);
            out.add(day);
        }
        return out;
    }

    /** 思考等级的中文标签，和桌面端保持一致 */
    public static String thinkingLabel(String level) {
        if ("off".equals(level)) return "关闭思考";
        if ("minimal".equals(level)) return "极简";
        if ("low".equals(level)) return "低";
        if ("medium".equals(level)) return "中";
        if ("high".equals(level)) return "高";
        if ("xhigh".equals(level)) return "很高";
        if ("max".equals(level)) return "最大";
        return level == null ? "" : level;
    }

    // ---- 第二批：项目面（文件） ----

    public static class FileEntry {
        public String name = "";
        public String path = "";
        public boolean dir;
        public long size;
        public long mtime;
    }

    public static class FileList {
        public String path = "";
        public String parent = "";
        public String root = "";
        public final List<FileEntry> entries = new ArrayList<>();
    }

    public static class FileContent {
        public String path = "";
        public String name = "";
        public String text = "";
        public long size;
        public long mtime;
        public boolean binary;
        public boolean truncated;
    }

    public static FileList fileList(JSONObject object) {
        FileList out = new FileList();
        if (object == null) return out;
        out.path = object.optString("path", "");
        out.parent = object.optString("parent", "");
        out.root = object.optString("root", "");
        JSONArray entries = object.optJSONArray("entries");
        if (entries == null) return out;
        for (int i = 0; i < entries.length(); i += 1) {
            JSONObject item = entries.optJSONObject(i);
            if (item == null) continue;
            FileEntry entry = new FileEntry();
            entry.name = item.optString("name", "");
            entry.path = item.optString("path", "");
            entry.dir = item.optBoolean("dir", false);
            entry.size = item.optLong("size", 0);
            entry.mtime = item.optLong("mtime", 0);
            if (!entry.path.isEmpty()) out.entries.add(entry);
        }
        return out;
    }

    /** 「绑定磁盘文件夹」里的一个目录 */
    public static class DirEntry {
        public String name = "";
        public String path = "";
        public String hint = "";
    }

    public static class DirListing {
        public String path = "";
        public String parent = "";
        public final List<DirEntry> entries = new ArrayList<>();
    }

    public static DirListing dirListing(JSONObject object) {
        DirListing out = new DirListing();
        if (object == null) return out;
        out.path = object.optString("path", "");
        out.parent = object.optString("parent", "");
        JSONArray entries = object.optJSONArray("entries");
        if (entries == null) return out;
        for (int i = 0; i < entries.length(); i += 1) {
            JSONObject item = entries.optJSONObject(i);
            if (item == null) continue;
            DirEntry entry = new DirEntry();
            entry.name = item.optString("name", "");
            entry.path = item.optString("path", "");
            entry.hint = item.optString("hint", "");
            if (!entry.path.isEmpty()) out.entries.add(entry);
        }
        return out;
    }

    public static FileContent fileContent(JSONObject object) {
        FileContent out = new FileContent();
        if (object == null) return out;
        out.path = object.optString("path", "");
        out.name = object.optString("name", "");
        out.text = object.optString("text", "");
        out.size = object.optLong("size", 0);
        out.mtime = object.optLong("mtime", 0);
        out.binary = object.optBoolean("binary", false);
        out.truncated = object.optBoolean("truncated", false);
        return out;
    }

    /** 文件大小：手机上不需要精确字节数，按 KB / MB 显示就够 */
    public static String bytes(long size) {
        if (size < 1024) return size + " B";
        if (size < 1024 * 1024) return String.format(Locale.US, "%.1f KB", size / 1024.0);
        return String.format(Locale.US, "%.1f MB", size / (1024.0 * 1024.0));
    }

    /** 终端一屏的状态：服务端每次回增量，手机端自己累积 */
    public static class TermState {
        public String cwd = "";
        public boolean running;
        public int seq;
        public int exitCode = Integer.MIN_VALUE;
        public String chunk = "";
        public String output = "";
        public String shell = "";
    }

    public static TermState termState(JSONObject object) {
        TermState out = new TermState();
        if (object == null) return out;
        out.cwd = object.optString("cwd", "");
        out.running = object.optBoolean("running", false);
        out.seq = object.optInt("seq", 0);
        if (object.isNull("exitCode")) out.exitCode = Integer.MIN_VALUE;
        else out.exitCode = object.optInt("exitCode", Integer.MIN_VALUE);
        out.chunk = object.optString("chunk", "");
        out.output = object.optString("output", "");
        out.shell = object.optString("shell", "");
        return out;
    }

    /** 终端里显示目录：去掉盘符前缀太长，只留末两段 */
    public static String shortPath(String path) {
        if (path == null || path.isEmpty()) return "~";
        String trimmed = path.replace('\\', '/');
        String[] parts = trimmed.split("/");
        if (parts.length <= 2) return trimmed;
        return "…/" + parts[parts.length - 2] + "/" + parts[parts.length - 1];
    }
}
