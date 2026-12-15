import { raw } from 'hono/html';
import type { Child } from 'hono/jsx';
import { STYLE } from './style';

type LayoutProps = { title: string; email: string; children?: Child };

export function Layout({ title, email, children }: LayoutProps) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title} - Artifactory</title>
        <style>{raw(STYLE)}</style>
      </head>
      <body>
        <header>
          <nav><a class="brand" href="/">Artifactory</a> <a href="/artifacts">All artifacts</a></nav>
          <div class="who">
            <span>{email}</span>
            <form method="post" action="/auth/logout"><button type="submit">Log out</button></form>
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
