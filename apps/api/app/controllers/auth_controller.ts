import type { HttpContext } from "@adonisjs/core/http";
import prisma from "#services/prisma";
import env from "#start/env";

let currentUser: {
  id: string;
  googleId: string;
  email: string;
  name: string | null;
  picture: string | null;
} | null = null;

export default class AuthController {
  private getClientId(): string {
    return env.get("GOOGLE_CLIENT_ID") || process.env.GOOGLE_CLIENT_ID || "";
  }

  private getClientSecret(): string {
    return (
      env.get("GOOGLE_CLIENT_SECRET") || process.env.GOOGLE_CLIENT_SECRET || ""
    );
  }

  private getCallbackUrl(): string {
    return (
      env.get("GOOGLE_CALLBACK_URL") ||
      process.env.GOOGLE_CALLBACK_URL ||
      "http://localhost:3333/api/auth/google/callback"
    );
  }

  /**
   * Return Google OAuth URL
   */
  async getGoogleUrl({ response }: HttpContext) {
    const clientId = this.getClientId();
    if (!clientId) {
      return response.badRequest({
        error: "GOOGLE_CLIENT_ID is not configured in apps/api/.env",
      });
    }

    const callbackUrl = this.getCallbackUrl();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: "code",
      scope: "openid email profile",
      access_type: "offline",
      prompt: "select_account",
    });

    const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    return response.json({ url });
  }

  /**
   * Handle Google OAuth Callback
   */
  async googleCallback({ request, response }: HttpContext) {
    const code = request.input("code");
    const errorParam = request.input("error");

    if (errorParam || !code) {
      return response.send(`
        <!DOCTYPE html>
        <html>
        <head><title>Authentication Failed</title></head>
        <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #0f172a; color: white; margin: 0;">
          <div style="background: #1e293b; padding: 32px; border-radius: 12px; text-align: center; max-width: 400px; border: 1px solid #ef4444;">
            <h2 style="color: #ef4444; margin: 0 0 12px;">Authentication Failed</h2>
            <p style="color: #94a3b8; font-size: 14px;">${errorParam || "No authorization code returned from Google."}</p>
          </div>
        </body>
        </html>
      `);
    }

    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();
    const callbackUrl = this.getCallbackUrl();

    try {
      // Exchange code for tokens
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: callbackUrl,
          grant_type: "authorization_code",
        }),
      });

      if (!tokenRes.ok) {
        const errText = await tokenRes.text();
        throw new Error(`Token exchange failed: ${errText}`);
      }

      const tokenData = (await tokenRes.json()) as { access_token: string };

      // Fetch user profile
      const userRes = await fetch(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        },
      );

      if (!userRes.ok) {
        throw new Error("Failed to fetch user profile from Google");
      }

      const profile = (await userRes.json()) as {
        sub: string;
        email: string;
        name?: string;
        picture?: string;
      };

      // Upsert user in database
      const user = await prisma.user.upsert({
        where: { googleId: profile.sub },
        update: {
          email: profile.email,
          name: profile.name || null,
          picture: profile.picture || null,
        },
        create: {
          googleId: profile.sub,
          email: profile.email,
          name: profile.name || null,
          picture: profile.picture || null,
        },
      });

      currentUser = user;

      return response.send(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Connected to Elip AI</title>
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        </head>
        <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #090d16; color: #f8fafc; margin: 0;">
          <div style="background: #111827; padding: 40px; border-radius: 16px; text-align: center; max-width: 420px; box-shadow: 0 20px 40px rgba(0,0,0,0.6); border: 1px solid #1f2937;">
            ${user.picture ? `<img src="${user.picture}" style="width: 72px; height: 72px; border-radius: 50%; margin-bottom: 16px; border: 2px solid #3b82f6;" />` : ""}
            <h2 style="margin: 0 0 6px; font-size: 22px;">Welcome, ${user.name || "User"}!</h2>
            <p style="color: #9ca3af; font-size: 14px; margin: 0 0 20px;">${user.email}</p>
            <div style="background: #064e3b; color: #34d399; font-size: 13px; font-weight: 600; padding: 8px 16px; border-radius: 8px; display: inline-block; margin-bottom: 20px;">
              ✓ Connected with Elip AI
            </div>
            <p style="color: #6b7280; font-size: 12px; margin: 0;">You can close this tab and return to the Elip AI desktop app.</p>
          </div>
          <script>
            setTimeout(() => { window.close(); }, 3500);
          </script>
        </body>
        </html>
      `);
    } catch (error: any) {
      console.error("Google OAuth callback error:", error);
      return response.status(500).send(`
        <!DOCTYPE html>
        <html>
        <head><title>Authentication Error</title></head>
        <body style="font-family: sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #0f172a; color: white;">
          <div style="background: #1e293b; padding: 32px; border-radius: 12px; text-align: center; max-width: 450px;">
            <h2 style="color: #ef4444;">Login Error</h2>
            <p style="color: #94a3b8; font-size: 14px;">${error.message}</p>
          </div>
        </body>
        </html>
      `);
    }
  }

  /**
   * Return current authenticated user
   */
  async me({ response }: HttpContext) {
    if (!currentUser) {
      const firstUser = await prisma.user.findFirst({
        orderBy: { updatedAt: "desc" },
      });
      if (firstUser) {
        currentUser = firstUser;
      }
    }
    return response.json({ user: currentUser });
  }

  /**
   * Logout user
   */
  async logout({ response }: HttpContext) {
    currentUser = null;
    return response.json({ success: true });
  }
}
