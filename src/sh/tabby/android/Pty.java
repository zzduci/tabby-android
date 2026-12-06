package sh.tabby.android;

public class Pty {
    static {
        try { System.loadLibrary("pty"); } catch (Throwable t) { }
    }

    /** Opens a PTY running the given shell in cwd. Returns {masterFd, pid} or null. */
    public static native int[] nativeOpen(String shell, String cwd, String rc, int cols, int rows);

    public static native void nativeResize(int master, int cols, int rows);

    public static native void nativeClose(int master, int pid);
}
