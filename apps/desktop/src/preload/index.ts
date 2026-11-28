import { contextBridge, ipcRenderer } from "electron";

interface LogEntry {
  message: string;
  type: "info" | "success" | "error" | "skip" | "match";
  jobTitle?: string;
  matchScore?: number;
}

contextBridge.exposeInMainWorld("api", {
  startAutomation: (data: { userProfile: string }) =>
    ipcRenderer.invoke("start-automation", data),
  stopAutomation: () => ipcRenderer.send("stop-automation"),
  pauseAutomation: () => ipcRenderer.send("pause-automation"),
  resumeAutomation: () => ipcRenderer.send("resume-automation"),
  saveResume: (buffer: ArrayBuffer) =>
    ipcRenderer.invoke("save-resume", buffer),
  selectResume: () => ipcRenderer.invoke("select-resume"),
  onAutomationStatus: (
    callback: (status: { isRunning: boolean; isPaused: boolean }) => void,
  ) => {
    const handler = (
      _: unknown,
      status: { isRunning: boolean; isPaused: boolean },
    ): void => callback(status);
    ipcRenderer.on("automation-status", handler);
    return () => {
      ipcRenderer.removeListener("automation-status", handler);
    };
  },
  downloadResume: () => ipcRenderer.invoke("download-resume"),
  onLog: (callback: (msg: LogEntry) => void) => {
    const handler = (_: unknown, msg: LogEntry): void => callback(msg);
    ipcRenderer.on("log", handler);
    return () => {
      ipcRenderer.removeListener("log", handler);
    };
  },
  getUserProfile: () => ipcRenderer.invoke("get-user-profile"),
  getApplications: () => ipcRenderer.invoke("get-applications"),
  getAuthUser: () => ipcRenderer.invoke("get-auth-user"),
  connectGoogleOAuth: () => ipcRenderer.invoke("connect-google-oauth"),
  logoutGoogleOAuth: () => ipcRenderer.invoke("logout-google-oauth"),
  onAuthChange: (callback: (user: any) => void) => {
    const handler = (_: unknown, user: any): void => callback(user);
    ipcRenderer.on("auth-changed", handler);
    return () => {
      ipcRenderer.removeListener("auth-changed", handler);
    };
  },
  onAuthError: (callback: (message: string) => void) => {
    const handler = (_: unknown, message: string): void => callback(message);
    ipcRenderer.on("auth-error", handler);
    return () => {
      ipcRenderer.removeListener("auth-error", handler);
    };
  },
  directGoogleLogin: () => ipcRenderer.send("direct-google-login"),
  browserEmailLogin: () => ipcRenderer.send("browser-email-login"),
  browserGoHome: () => ipcRenderer.send("browser-go-home"),
  browserGoBack: () => ipcRenderer.send("browser-go-back"),
  browserReload: () => ipcRenderer.send("browser-reload"),
});
