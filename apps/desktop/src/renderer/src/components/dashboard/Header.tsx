import { JSX } from "react";

export function Header(): JSX.Element {
  return (
    <header>
      <h1 className="text-xl font-bold">elip ai</h1>
      <p className="text-sm text-muted-foreground">
        Automated WorkAtAStartup Applier
      </p>
    </header>
  );
}
