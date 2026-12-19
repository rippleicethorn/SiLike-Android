package app.silike.android.host;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.concurrent.CountDownLatch;

/**
 * Serves the bundled silike shell on the desktop JVM with the very same {@link LocalHostServer}
 * the Android app runs, so the complete boot (runtime compile, 57 MB system image download, home
 * screen) can be exercised in a desktop browser:
 *
 * <pre>
 *   gradlew :app:desktopHost -Pport=38219
 *   chrome http://127.0.0.1:38219/
 * </pre>
 */
public final class DesktopHost {
    public static void main(String[] args) throws Exception {
        int port = args.length > 0 ? Integer.parseInt(args[0]) : 38219;
        File shellDir = new File(args.length > 1 ? args[1] : "src/main/assets/silike");
        File cacheDir = new File(args.length > 2 ? args[2] : "build/desktop-host-cache");
        // Optional 4th argument: an upstream origin to proxy uncached paths from. Omitted = offline,
        // serving only what is bundled in the shell directory — the same mode the Android app uses.
        String upstreamArg = args.length > 3 ? args[3] : "";
        String upstreamBase = upstreamArg.isEmpty() ? null : upstreamArg;
        if (!shellDir.isDirectory()) {
            System.err.println("shell directory not found: " + shellDir.getAbsolutePath());
            System.exit(2);
        }
        ShellSource shell = path -> {
            File file = new File(shellDir, path);
            if (!file.isFile()) {
                return null;
            }
            try {
                return new FileInputStream(file);
            } catch (java.io.FileNotFoundException missing) {
                return null;
            }
        };
        LocalHostServer server = new LocalHostServer(port, shell, cacheDir, upstreamBase,
                message -> {
                    System.out.println("[host] " + message);
                    return kotlin.Unit.INSTANCE;
                });
        int bound = server.start();
        System.out.println("silike desktop host: http://127.0.0.1:" + bound + "/");
        System.out.println("cache: " + cacheDir.getAbsolutePath());
        Runtime.getRuntime().addShutdownHook(new Thread(server::stop));
        new CountDownLatch(1).await();
    }
}