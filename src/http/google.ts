export interface GoogleClient {
  authUrl(state: string, codeVerifier: string): URL;
  exchange(code: string, codeVerifier: string): Promise<{ email: string; emailVerified: boolean }>;
}
