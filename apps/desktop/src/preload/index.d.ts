import { ElectronAPI } from "@electron-toolkit/preload";

declare global {
  interface Window {
    electron: ElectronAPI;
    api: {
      startAutomation: (data: { userProfile: string }) => Promise<void>;
      stopAutomation: () => void;
      pauseAutomation: () => void;
      resumeAutomation: () => void;
      saveResume: (buffer: ArrayBuffer) => Promise<boolean>;
      selectResume: () => Promise<{ canceled?: boolean; success?: boolean }>;
      downloadResume: () => Promise<void>;
      onLog: (callback: (msg: unknown) => void) => () => void;
      onAutomationStatus: (
        callback: (status: { isRunning: boolean; isPaused: boolean }) => void,
      ) => () => void;
      getUserProfile: () => Promise<{ hasResume: boolean } | null>;
    };
  }
}
