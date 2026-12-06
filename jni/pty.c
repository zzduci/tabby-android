#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <sys/types.h>
#include <termios.h>

JNIEXPORT jintArray JNICALL
Java_sh_tabby_android_Pty_nativeOpen(JNIEnv *env, jclass clazz, jstring jshell, jstring jcwd, jstring jrc, jint cols, jint rows) {
    const char *shell = (*env)->GetStringUTFChars(env, jshell, NULL);
    const char *cwd = (*env)->GetStringUTFChars(env, jcwd, NULL);
    const char *rc = (jrc != NULL) ? (*env)->GetStringUTFChars(env, jrc, NULL) : NULL;

    struct winsize ws;
    ws.ws_col = (unsigned short) cols;
    ws.ws_row = (unsigned short) rows;
    ws.ws_xpixel = 0;
    ws.ws_ypixel = 0;

    int master = posix_openpt(O_RDWR | O_NOCTTY);
    if (master < 0) {
        (*env)->ReleaseStringUTFChars(env, jshell, shell);
        (*env)->ReleaseStringUTFChars(env, jcwd, cwd);
        return NULL;
    }
    if (grantpt(master) != 0 || unlockpt(master) != 0) {
        close(master);
        (*env)->ReleaseStringUTFChars(env, jshell, shell);
        (*env)->ReleaseStringUTFChars(env, jcwd, cwd);
        return NULL;
    }
    char *slaveName = ptsname(master);
    if (slaveName == NULL) {
        close(master);
        (*env)->ReleaseStringUTFChars(env, jshell, shell);
        (*env)->ReleaseStringUTFChars(env, jcwd, cwd);
        return NULL;
    }
    // copy slave name because ptsname buffer may be reused after fork
    char slaveCopy[256];
    strncpy(slaveCopy, slaveName, sizeof(slaveCopy) - 1);
    slaveCopy[sizeof(slaveCopy) - 1] = '\0';

    ioctl(master, TIOCSWINSZ, &ws);

    pid_t pid = fork();
    if (pid < 0) {
        close(master);
        (*env)->ReleaseStringUTFChars(env, jshell, shell);
        (*env)->ReleaseStringUTFChars(env, jcwd, cwd);
        return NULL;
    }
    if (pid == 0) {
        setsid();
        int slave = open(slaveCopy, O_RDWR);
        if (slave < 0) { _exit(1); }
#ifdef TIOCSCTTY
        ioctl(slave, TIOCSCTTY, 0);
#endif
        dup2(slave, 0);
        dup2(slave, 1);
        dup2(slave, 2);
        if (slave > 2) { close(slave); }
        if (cwd != NULL && cwd[0] != '\0') { chdir(cwd); }
        setenv("TERM", "xterm-256color", 1);
        setenv("HOME", (cwd && cwd[0]) ? cwd : "/", 1);
        setenv("PATH", "/sbin:/system/sbin:/system/bin:/system/xbin", 1);
        if (rc != NULL && rc[0] != '\0') { setenv("ENV", rc, 1); }
        execl(shell, "sh", "-i", (char *) NULL);
        _exit(127);
    }

    jint vals[2];
    vals[0] = (jint) master;
    vals[1] = (jint) pid;
    jintArray arr = (*env)->NewIntArray(env, 2);
    (*env)->SetIntArrayRegion(env, arr, 0, 2, vals);
    (*env)->ReleaseStringUTFChars(env, jshell, shell);
    (*env)->ReleaseStringUTFChars(env, jcwd, cwd);
    if (rc != NULL) { (*env)->ReleaseStringUTFChars(env, jrc, rc); }
    return arr;
}

JNIEXPORT void JNICALL
Java_sh_tabby_android_Pty_nativeResize(JNIEnv *env, jclass clazz, jint master, jint cols, jint rows) {
    struct winsize ws;
    ws.ws_col = (unsigned short) cols;
    ws.ws_row = (unsigned short) rows;
    ws.ws_xpixel = 0;
    ws.ws_ypixel = 0;
    ioctl(master, TIOCSWINSZ, &ws);
}

JNIEXPORT void JNICALL
Java_sh_tabby_android_Pty_nativeClose(JNIEnv *env, jclass clazz, jint master, jint pid) {
    if (pid > 0) { kill((pid_t) pid, SIGHUP); }
    if (master >= 0) { close(master); }
}
