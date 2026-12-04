import java.io.File;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;

/**
 * Print the jar that owns a class, preferring its `-sources.jar` sibling.
 * Usage: ClassLocator <classpath-file> <fully-qualified-class>
 */
public final class ClassLocator {
    public static void main(String[] args) throws Exception {
        Path classpathFile = Paths.get(args[0]);
        String fqn = args[1];
        String classpath = Files.readString(classpathFile).trim();
        URL[] urls = Arrays.stream(classpath.split(File.pathSeparator))
            .filter(part -> !part.isBlank())
            .map(ClassLocator::toUrl)
            .toArray(URL[]::new);
        try (URLClassLoader loader = new URLClassLoader(urls, null)) {
            Class<?> type = Class.forName(fqn, false, loader);
            URL location = type.getProtectionDomain().getCodeSource().getLocation();
            Path jar = Paths.get(location.toURI());
            Path sources = Paths.get(jar.toString().replaceAll("\\.jar$", "-sources.jar"));
            System.out.println(Files.exists(sources) ? sources : jar);
        }
    }

    private static URL toUrl(String value) {
        try {
            Path path = Paths.get(value);
            return path.toUri().toURL();
        } catch (Exception error) {
            throw new IllegalArgumentException(value, error);
        }
    }
}
