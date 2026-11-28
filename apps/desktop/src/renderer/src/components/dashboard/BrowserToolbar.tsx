import { useState, useEffect, JSX } from "react";
import {
  ArrowLeft,
  RotateCcw,
  Home,
  Mail,
  LogOut,
  CheckCircle,
} from "lucide-react";
import { Button } from "../ui/button";

interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  picture: string | null;
}

export function BrowserToolbar(): JSX.Element {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    // @ts-ignore
    window.api?.getAuthUser?.().then((u: AuthUser | null) => {
      if (u) setUser(u);
    });

    // @ts-ignore
    const cleanup = window.api?.onAuthChange?.((u: AuthUser | null) => {
      setUser(u);
      setIsConnecting(false);
      setErrorMessage(null);
    });

    // @ts-ignore
    const cleanupError = window.api?.onAuthError?.((message: string) => {
      setIsConnecting(false);
      setErrorMessage(message);
    });

    return () => {
      cleanup?.();
      cleanupError?.();
    };
  }, []);

  const handleConnectGoogleOAuth = async (): Promise<void> => {
    setIsConnecting(true);
    setErrorMessage(null);
    try {
      // @ts-ignore
      await window.api?.connectGoogleOAuth?.();
    } catch (err: any) {
      setIsConnecting(false);
      setErrorMessage(
        err.message?.includes("GOOGLE_CLIENT_ID")
          ? "Set GOOGLE_CLIENT_ID in apps/api/.env first"
          : "Failed to open Google OAuth",
      );
    }
  };

  const handleLogout = async (): Promise<void> => {
    // @ts-ignore
    await window.api?.logoutGoogleOAuth?.();
    setUser(null);
  };

  const handleEmailLogin = (): void => {
    // @ts-ignore
    window.api?.browserEmailLogin?.();
  };

  const handleBack = (): void => {
    // @ts-ignore
    window.api?.browserGoBack?.();
  };

  const handleReload = (): void => {
    // @ts-ignore
    window.api?.browserReload?.();
  };

  const handleHome = (): void => {
    // @ts-ignore
    window.api?.browserGoHome?.();
  };

  return (
    <div className="bg-card border rounded-lg p-2.5 space-y-2.5">
      {/* Browser Navigation */}
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          Browser View
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            className="h-7 px-2"
            onClick={handleBack}
            title="Go Back"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="text-xs">Back</span>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className="h-7 px-2"
            onClick={handleReload}
            title="Reload Page"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="text-xs">Reload</span>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className="h-7 px-2"
            onClick={handleHome}
            title="WorkAtAStartup Home"
          >
            <Home className="h-3.5 w-3.5" />
            <span className="text-xs">Home</span>
          </Button>
        </div>
      </div>

      {/* Google OAuth Section */}
      {user ? (
        <div className="bg-muted/50 border rounded-md p-2 flex items-center justify-between">
          <div className="flex items-center gap-2 overflow-hidden">
            {user.picture ? (
              <img
                src={user.picture}
                alt=""
                className="w-7 h-7 rounded-full border shrink-0"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-primary/20 flex items-center justify-center text-xs font-bold shrink-0">
                {user.name?.[0] || user.email[0].toUpperCase()}
              </div>
            )}
            <div className="overflow-hidden">
              <div className="text-xs font-medium truncate flex items-center gap-1">
                {user.name || "Google User"}
                <CheckCircle className="w-3 h-3 text-emerald-500 shrink-0" />
              </div>
              <div className="text-[11px] text-muted-foreground truncate">
                {user.email}
              </div>
            </div>
          </div>
          <Button
            variant="ghost"
            size="xs"
            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
            onClick={handleLogout}
            title="Disconnect Google Account"
          >
            <LogOut className="w-3.5 h-3.5" />
          </Button>
        </div>
      ) : (
        <div className="space-y-1">
          <Button
            variant="outline"
            size="sm"
            className="w-full flex items-center justify-center gap-2 border-blue-200 dark:border-blue-900/40 hover:bg-blue-50 dark:hover:bg-blue-950/20 text-blue-600 dark:text-blue-400 font-medium cursor-pointer"
            onClick={handleConnectGoogleOAuth}
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
              />
            </svg>
            <span className="truncate">
              {isConnecting
                ? "Waiting in browser... (Click to retry)"
                : "Connect with Google OAuth"}
            </span>
          </Button>
          {errorMessage && (
            <p className="text-[11px] text-destructive text-center">
              {errorMessage}
            </p>
          )}
        </div>
      )}

      {/* WorkAtAStartup Navigation Shortcuts */}
      <div className="space-y-1.5 pt-1 border-t">
        <Button
          variant="secondary"
          size="sm"
          className="w-full flex items-center justify-center gap-2 text-xs font-medium cursor-pointer"
          onClick={handleEmailLogin}
        >
          <Mail className="w-3.5 h-3.5" />
          Sign in / Sign up with Email & Password
        </Button>
      </div>
    </div>
  );
}
