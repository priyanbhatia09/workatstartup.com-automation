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
      getApplications: () => Promise<any[]>;
      getAuthUser: () => Promise<any>;
      connectGoogleOAuth: () => Promise<{ success: boolean }>;
      logoutGoogleOAuth: () => Promise<{ success: boolean }>;
      onAuthChange: (callback: (user: any) => void) => () => void;
      onAuthError: (callback: (message: string) => void) => () => void;
      browserEmailLogin: () => void;
      browserGoHome: () => void;
      browserGoBack: () => void;
      browserReload: () => void;
    };
  }
}
