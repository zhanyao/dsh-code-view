import com.sun.source.doctree.DocCommentTree;
import com.sun.source.tree.*;
import com.sun.source.util.*;

import javax.lang.model.element.*;
import javax.lang.model.type.*;
import javax.lang.model.util.Elements;
import javax.tools.*;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.stream.*;

/**
 * Precise Java navigation engine built on the JDK's javac Tree API.
 *
 * Reads one JSON request per line from stdin and writes one JSON response per
 * line to stdout. The first line of stderr is READY once attribution finished;
 * diagnostics before that are non-fatal (missing optional dependencies).
 */
public final class CodeEngine {
    private final JavacTask task;
    private final Trees trees;
    private final DocTrees docTrees;
    private final SourcePositions positions;
    private final List<CompilationUnitTree> units;
    private final Map<URI, CompilationUnitTree> unitByUri;
    private final PrintStream out;

    public static void main(String[] args) throws Exception {
        String classpath = "";
        String moduleRoot = null;
        String sourcePath = null;
        List<String> sourceRoots = new ArrayList<>();
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--classpath": classpath = args[++i]; break;
                case "--classpathFile": classpath = Files.readString(Paths.get(args[++i]), StandardCharsets.UTF_8).trim(); break;
                case "--root": moduleRoot = args[++i]; break;
                case "--sources": sourceRoots.add(args[++i]); break;
                case "--sourcepath": sourcePath = args[++i]; break;
                default: break;
            }
        }
        List<Path> files = new ArrayList<>();
        for (String root : sourceRoots) {
            try (Stream<Path> stream = Files.walk(Paths.get(root))) {
                stream.filter(p -> p.toString().endsWith(".java")).forEach(files::add);
            }
        }
        if (moduleRoot != null) {
            try (Stream<Path> stream = Files.walk(Paths.get(moduleRoot))) {
                stream.filter(p -> p.toString().endsWith(".java") && p.toString().contains("src/main/java"))
                      .forEach(p -> { if (!files.contains(p)) files.add(p); });
            }
        }
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) { System.err.println("NO_JDK"); System.exit(2); }
        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        try (StandardJavaFileManager fm = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            Iterable<? extends JavaFileObject> objects = fm.getJavaFileObjectsFromPaths(files);
            List<String> options = new ArrayList<>(List.of("-proc:none", "-nowarn", "-XDshould-stop.ifError=FLOW", "-encoding", "UTF-8"));
            if (!classpath.isEmpty()) { options.add("-classpath"); options.add(classpath); }
            if (sourcePath != null && !sourcePath.isEmpty()) { options.add("-sourcepath"); options.add(sourcePath); }
            JavacTask task = (JavacTask) compiler.getTask(null, fm, diagnostics, options, null, objects);
            CodeEngine engine = new CodeEngine(task);
            engine.analyze();
            engine.serve();
        }
    }

    private CodeEngine(JavacTask task) {
        this.task = task;
        this.trees = Trees.instance(task);
        this.docTrees = DocTrees.instance(task);
        this.positions = trees.getSourcePositions();
        this.out = new PrintStream(new BufferedOutputStream(System.out), true, StandardCharsets.UTF_8);
        this.units = new ArrayList<>();
        this.unitByUri = new HashMap<>();
    }

    private void analyze() throws IOException {
        long started = System.currentTimeMillis();
        for (CompilationUnitTree unit : task.parse()) {
            units.add(unit);
            unitByUri.put(normalize(unit.getSourceFile().toUri()), unit);
        }
        task.analyze();
        System.err.println("READY files=" + units.size() + " ms=" + (System.currentTimeMillis() - started));
    }

    private static URI normalize(URI uri) {
        try { return Paths.get(uri).toAbsolutePath().normalize().toUri(); } catch (Exception e) { return uri; }
    }

    private void serve() throws IOException {
        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = reader.readLine()) != null) {
            if (line.isBlank()) continue;
            long started = System.currentTimeMillis();
            try {
                Map<String, String> request = parseFlatJson(line);
                String op = request.getOrDefault("op", "");
                String path = request.getOrDefault("path", "");
                int lineNo = parseInt(request.get("line"), 0);
                int column = parseInt(request.get("column"), 0);
                String response;
                switch (op) {
                    case "define": response = define(path, lineNo, column); break;
                    case "references": response = references(path, lineNo, column); break;
                    case "implementations": response = implementations(path, lineNo, column); break;
                    case "hover": response = hover(path, lineNo, column); break;
                    case "callers": response = callHierarchy(path, lineNo, column, true); break;
                    case "callees": response = callHierarchy(path, lineNo, column, false); break;
                    case "ping": response = "\"ok\":true"; break;
                    default: response = "\"ok\":false,\"error\":\"unknown op\"";
                }
                out.println("{" + response + ",\"ms\":" + (System.currentTimeMillis() - started) + "}");
            } catch (Throwable error) {
                out.println("{\"ok\":false,\"error\":" + json(String.valueOf(error.getMessage())) + "}");
            }
        }
    }

    private CompilationUnitTree unitOf(String path) {
        try {
            return unitByUri.get(normalize(Paths.get(path).toAbsolutePath().toUri()));
        } catch (Exception e) {
            return null;
        }
    }

    private TreePath pathAt(CompilationUnitTree unit, long position) {
        final TreePath[] best = { null };
        final long[] bestSpan = { Long.MAX_VALUE };
        new TreePathScanner<Void, Void>() {
            private void consider(Tree tree) {
                long start = positions.getStartPosition(unit, tree);
                long end = positions.getEndPosition(unit, tree);
                if (start < 0 || end < 0 || position < start || position >= end) return;
                long span = end - start;
                if (span < bestSpan[0]) { bestSpan[0] = span; best[0] = getCurrentPath(); }
            }
            @Override public Void visitIdentifier(IdentifierTree tree, Void v) { consider(tree); return super.visitIdentifier(tree, v); }
            @Override public Void visitMemberSelect(MemberSelectTree tree, Void v) { consider(tree); return super.visitMemberSelect(tree, v); }
            @Override public Void visitMethodInvocation(MethodInvocationTree tree, Void v) { consider(tree); return super.visitMethodInvocation(tree, v); }
            @Override public Void visitNewClass(NewClassTree tree, Void v) { consider(tree); return super.visitNewClass(tree, v); }
        }.scan(unit, null);
        return best[0];
    }


    /** Element at a source position: an identifier usage, or a declaration name. */
    private Element elementAt(CompilationUnitTree unit, long position) {
        TreePath path = pathAt(unit, position);
        Element element = path == null ? null : trees.getElement(path);
        if (element != null) return element;
        return declarationElementAt(unit, position);
    }

    private Element declarationElementAt(CompilationUnitTree unit, long position) {
        final CharSequence source;
        try {
            source = unit.getSourceFile().getCharContent(true);
        } catch (IOException error) {
            return null;
        }
        final Element[] found = { null };
        new TreePathScanner<Void, Void>() {
            private void check(String name, char... stops) {
                if (found[0] != null || name.isEmpty()) return;
                long start = positions.getStartPosition(unit, getCurrentPath().getLeaf());
                if (start < 0 || position < start) return;
                long end = start;
                int limit = 0;
                while (end < source.length() && limit++ < 600) {
                    char c = source.charAt((int) end);
                    boolean stop = false;
                    for (char target : stops) if (c == target) { stop = true; break; }
                    if (stop) break;
                    end++;
                }
                String header = source.subSequence((int) start, (int) Math.min(source.length(), end)).toString();
                int index = header.indexOf(name);
                while (index >= 0) {
                    long at = start + index;
                    if (position >= at && position < at + name.length()) {
                        found[0] = trees.getElement(getCurrentPath());
                        return;
                    }
                    index = header.indexOf(name, index + 1);
                }
            }
            @Override public Void visitClass(ClassTree tree, Void v) {
                check(tree.getSimpleName().toString(), '{', '(', ';', '=');
                return super.visitClass(tree, v);
            }
            @Override public Void visitMethod(MethodTree tree, Void v) {
                check(tree.getName().toString(), '(', ';', '=');
                return super.visitMethod(tree, v);
            }
            @Override public Void visitVariable(VariableTree tree, Void v) {
                check(tree.getName().toString(), '=', ';', ',', ')');
                return super.visitVariable(tree, v);
            }
        }.scan(unit, null);
        return found[0];
    }

    private static String json(String value) {
        if (value == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default: b.append(c);
            }
        }
        return b.append('"').toString();
    }

    private String locationJson(Element element, String confidence) {
        TreePath path = element == null ? null : trees.getPath(element);
        if (path == null) return null;
        CompilationUnitTree unit = path.getCompilationUnit();
        Tree tree = path.getLeaf();
        long start = positions.getStartPosition(unit, tree);
        if (start < 0) return null;
        long line = unit.getLineMap().getLineNumber(start);
        long column = unit.getLineMap().getColumnNumber(start);
        String file;
        try { file = Paths.get(unit.getSourceFile().toUri()).toString(); } catch (Exception e) { return null; }
        String name = element.getSimpleName().toString();
        String kind = element.getKind().name().toLowerCase(Locale.ROOT);
        return "{\"path\":" + json(file) + ",\"line\":" + line + ",\"col\":" + column
            + ",\"name\":" + json(name) + ",\"kind\":" + json(kind)
            + ",\"signature\":" + json(element.toString()) + ",\"container\":" + json(containerOf(element))
            + ",\"confidence\":" + json(confidence) + "}";
    }

    private static String containerOf(Element element) {
        Element parent = element.getEnclosingElement();
        if (parent == null) return "";
        if (parent.getKind() == ElementKind.CLASS || parent.getKind() == ElementKind.INTERFACE
            || parent.getKind() == ElementKind.ENUM || parent.getKind() == ElementKind.RECORD) {
            return parent.toString();
        }
        return parent.toString();
    }

    private String define(String path, int line, int column) {
        CompilationUnitTree unit = unitOf(path);
        if (unit == null) return "\"ok\":false,\"error\":\"unit not loaded\"";
        long position = unit.getLineMap().getStartPosition(line) + column - 1;
        Element element = elementAt(unit, position);
        if (element == null) return "\"ok\":true,\"confidence\":\"none\",\"locations\":[],\"candidates\":[]";
        String loc = locationJson(element, "precise");
        if (loc == null) {
            return "\"ok\":true,\"confidence\":\"external\",\"locations\":[],\"candidates\":[],\"name\":" + json(element.getSimpleName().toString());
        }
        return "\"ok\":true,\"confidence\":\"precise\",\"locations\":[" + loc + "],\"candidates\":[]";
    }

    private String hover(String path, int line, int column) {
        CompilationUnitTree unit = unitOf(path);
        if (unit == null) return "\"ok\":false,\"error\":\"unit not loaded\"";
        long position = unit.getLineMap().getStartPosition(line) + column - 1;
        TreePath pathAt = pathAt(unit, position);
        Element element = pathAt == null ? null : trees.getElement(pathAt);
        if (element == null) return "\"ok\":true,\"signature\":\"\",\"doc\":\"\"";
        String doc = "";
        try {
            TreePath declaration = trees.getPath(element);
            if (declaration != null) {
                DocCommentTree comment = docTrees.getDocCommentTree(declaration);
                if (comment != null) doc = comment.toString().trim();
            }
        } catch (Exception ignored) { }
        return "\"ok\":true,\"signature\":" + json(element.toString()) + ",\"doc\":" + json(doc)
            + ",\"kind\":" + json(element.getKind().name().toLowerCase(Locale.ROOT));
    }

    private String references(String path, int line, int column) {
        CompilationUnitTree unit = unitOf(path);
        if (unit == null) return "\"ok\":false,\"error\":\"unit not loaded\"";
        long position = unit.getLineMap().getStartPosition(line) + column - 1;
        Element target = elementAt(unit, position);
        if (target == null) return "\"ok\":true,\"groups\":[],\"truncated\":false";
        Map<String, List<String>> groups = new LinkedHashMap<>();
        for (CompilationUnitTree candidate : units) {
            List<String> matches = new ArrayList<>();
            new TreePathScanner<Void, Void>() {
                private void consider(Tree tree) {
                    long start = positions.getStartPosition(candidate, tree);
                    if (start < 0) return;
                    Element element = trees.getElement(getCurrentPath());
                    if (element == null || !element.equals(target)) return;
                    long lineNo = candidate.getLineMap().getLineNumber(start);
                    long colNo = candidate.getLineMap().getColumnNumber(start);
                    matches.add("{\"line\":" + lineNo + ",\"column\":" + colNo + "}");
                }
                @Override public Void visitIdentifier(IdentifierTree tree, Void v) { consider(tree); return super.visitIdentifier(tree, v); }
                @Override public Void visitMemberSelect(MemberSelectTree tree, Void v) { consider(tree); return super.visitMemberSelect(tree, v); }
                @Override public Void visitMethodInvocation(MethodInvocationTree tree, Void v) { consider(tree); return super.visitMethodInvocation(tree, v); }
            }.scan(candidate, null);
            if (!matches.isEmpty()) {
                String file;
                try { file = Paths.get(candidate.getSourceFile().toUri()).toString(); } catch (Exception e) { continue; }
                groups.put(file, matches);
            }
        }
        StringBuilder b = new StringBuilder("\"ok\":true,\"groups\":[");
        boolean first = true;
        for (Map.Entry<String, List<String>> group : groups.entrySet()) {
            if (!first) b.append(',');
            first = false;
            b.append("{\"path\":").append(json(group.getKey()))
             .append(",\"matches\":[").append(String.join(",", group.getValue())).append("]}");
        }
        return b.append("],\"truncated\":false").toString();
    }

    private String implementations(String path, int line, int column) {
        CompilationUnitTree unit = unitOf(path);
        if (unit == null) return "\"ok\":false,\"error\":\"unit not loaded\"";
        long position = unit.getLineMap().getStartPosition(line) + column - 1;
        TreePath pathAt = pathAt(unit, position);
        Element target = pathAt == null ? null : trees.getElement(pathAt);
        if (target == null) return "\"ok\":true,\"locations\":[]";
        TypeElement targetType = null;
        if (target instanceof TypeElement) targetType = (TypeElement) target;
        else if (target instanceof ExecutableElement) {
            Element owner = target.getEnclosingElement();
            if (owner instanceof TypeElement) targetType = (TypeElement) owner;
        }
        final TypeElement superType = targetType;
        if (superType == null) return "\"ok\":true,\"locations\":[]";
        Elements elements = task.getElements();
        List<String> locations = new ArrayList<>();
        for (CompilationUnitTree candidate : units) {
            new TreePathScanner<Void, Void>() {
                @Override public Void visitClass(ClassTree tree, Void v) {
                    Element element = trees.getElement(getCurrentPath());
                    if (element instanceof TypeElement && !element.equals(superType)) {
                        try {
                            TypeMirror candidateType = element.asType();
                            if (task.getTypes().isSubtype(candidateType, superType.asType())) {
                                String loc = locationJson(element, "implementation");
                                if (loc != null) locations.add(loc);
                            }
                        } catch (Exception ignored) { }
                    }
                    return super.visitClass(tree, v);
                }
            }.scan(candidate, null);
        }
        return "\"ok\":true,\"locations\":[" + String.join(",", locations) + "]";
    }

    private String callHierarchy(String path, int line, int column, boolean callers) {
        CompilationUnitTree unit = unitOf(path);
        if (unit == null) return "\"ok\":false,\"error\":\"unit not loaded\"";
        long position = unit.getLineMap().getStartPosition(line) + column - 1;
        TreePath pathAt = pathAt(unit, position);
        Element element = pathAt == null ? null : trees.getElement(pathAt);
        if (element == null) return "\"ok\":true,\"locations\":[]";
        List<String> locations = new ArrayList<>();
        if (callers) {
            for (CompilationUnitTree candidate : units) {
                new TreePathScanner<Void, Void>() {
                    @Override public Void visitMethodInvocation(MethodInvocationTree tree, Void v) {
                        Element called = trees.getElement(getCurrentPath());
                        if (called != null && called.equals(element)) {
                            Element enclosing = enclosingMethod();
                            String loc = enclosing == null ? null : locationJson(enclosing, "caller");
                            if (loc != null) locations.add(loc);
                        }
                        return super.visitMethodInvocation(tree, v);
                    }
                    private Element enclosingMethod() {
                        TreePath current = getCurrentPath();
                        while (current != null) {
                            if (current.getLeaf() instanceof MethodTree) return trees.getElement(current);
                            current = current.getParentPath();
                        }
                        return null;
                    }
                }.scan(candidate, null);
            }
        } else {
            TreePath declaration = trees.getPath(element);
            if (declaration != null && declaration.getLeaf() instanceof MethodTree) {
                new TreePathScanner<Void, Void>() {
                    @Override public Void visitMethodInvocation(MethodInvocationTree tree, Void v) {
                        Element callee = trees.getElement(getCurrentPath());
                        String loc = callee == null ? null : locationJson(callee, "callee");
                        if (loc != null) locations.add(loc);
                        return super.visitMethodInvocation(tree, v);
                    }
                }.scan(declaration, null);
            }
        }
        return "\"ok\":true,\"locations\":[" + String.join(",", locations) + "]";
    }

    private static Map<String, String> parseFlatJson(String line) {
        Map<String, String> map = new HashMap<>();
        int i = 0;
        int n = line.length();
        while (i < n) {
            while (i < n && (line.charAt(i) == '{' || line.charAt(i) == ',' || Character.isWhitespace(line.charAt(i)))) i++;
            if (i >= n) break;
            int keyStart = i;
            while (i < n && line.charAt(i) != ':') i++;
            String key = line.substring(keyStart, i).trim();
            if (key.startsWith("\"") && key.endsWith("\"")) key = key.substring(1, key.length() - 1);
            i++;
            while (i < n && Character.isWhitespace(line.charAt(i))) i++;
            StringBuilder value = new StringBuilder();
            if (i < n && line.charAt(i) == '"') {
                i++;
                while (i < n) {
                    char c = line.charAt(i);
                    if (c == '\\' && i + 1 < n) {
                        char next = line.charAt(i + 1);
                        if (next == '"' || next == '\\') value.append(next);
                        else if (next == 'n') value.append('\n');
                        else if (next == 'r') value.append('\r');
                        else if (next == 't') value.append('\t');
                        else value.append(next);
                        i += 2;
                        continue;
                    }
                    if (c == '"') { i++; break; }
                    value.append(c);
                    i++;
                }
            } else {
                while (i < n && line.charAt(i) != ',' && line.charAt(i) != '}') value.append(line.charAt(i++));
            }
            map.put(key, value.toString().trim());
        }
        return map;
    }

    private static int parseInt(String value, int fallback) {
        try { return Integer.parseInt(value.trim()); } catch (Exception e) { return fallback; }
    }
}
