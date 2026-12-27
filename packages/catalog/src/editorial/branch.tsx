import * as React from "react";

import { Icon } from "../components/icons";
import { BUTTON_CLASS } from "../components/ui";
import { useCatalog } from "../context/CatalogContext";
import type { CatalogManifest } from "../types";
import { PRIMARY_CLASS } from "./create";
import { EditIcon } from "./icons";
import { Picker } from "./parts";
import { committing, useBranches, useCommitting } from "./repository";
import { plural, useIsSlow } from "./SaveBar";
import { suggestBranch, toBranchName } from "./suggest";

/**
 * The branch that is checked out, which is where a commit goes, and the way to another one or to a
 * new one. Whatever is not committed comes along.
 */
export function BranchPicker({ className = "" }: { className?: string }) {
  const { state, busy } = useCommitting();
  const branches = useBranches();
  const isSlow = useIsSlow(busy === "branch");
  const names = branches.map(({ name }) => name);
  const branch = state?.branch;
  return (
    <Picker
      label="Find a branch, or name a new one"
      empty="Name the first branch"
      isWide
      options={branches.map(({ name, remote }) => ({
        value: name,
        detail: remote && `on ${remote}`,
      }))}
      chosen={branch === undefined ? [] : [branch]}
      suggested={suggestBranch(committing.getSubject(), names)}
      create={(typed) => {
        const name = toBranchName(typed);
        if (!name || names.includes(name)) return undefined;
        return (
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0">New branch</span>
            <span className="min-w-0 truncate font-mono text-xs text-text">{name}</span>
          </span>
        );
      }}
      onChoose={(value) => {
        const isKnown = names.includes(value);
        void committing.switchTo(isKnown ? value : toBranchName(value)!, !isKnown);
      }}
      className={`${BUTTON_CLASS} min-w-0 !px-2.5 aria-expanded:border-edge aria-expanded:bg-raised pointer-coarse:h-10 ${className}`}
    >
      <EditIcon name="branch" className="h-3.5 w-3.5 shrink-0 text-muted" />
      <span className="sr-only">Branch </span>
      <span className="min-w-0 truncate">
        {isSlow ? "Switching" : (branch ?? "Choose a branch")}
      </span>
      <Icon name="chevronDown" className="-ml-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
    </Picker>
  );
}

/** Where a pushed branch is proposed to be merged, on the site of whoever hosts the repository */
function getRequestUrl(links: CatalogManifest["links"], branch: string): string | undefined {
  const { provider, repository } = links ?? {};
  if (!provider || !repository) return undefined;
  // Without what the remote says is its main branch, that is one of the two names it always has
  const isMain =
    links?.branchKind === "default" ? branch === links.branch : /^(main|master)$/.test(branch);
  if (isMain) return undefined;
  const name = encodeURIComponent(branch);
  return {
    github: `${repository}/compare/${name}?expand=1`,
    gitlab: `${repository}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${name}`,
    bitbucket: `${repository}/pull-requests/new?source=${name}`,
  }[provider];
}

/** What comes after a commit: to push it, and then to have it merged */
export function NextStep({ isPrimary }: { isPrimary?: boolean }) {
  const { state, busy } = useCommitting();
  const { manifest } = useCatalog();
  const isSlow = useIsSlow(busy === "push");
  const { branch, remote } = state ?? {};
  if (!branch || !remote) return null;
  if (remote.unpushed > 0) {
    return (
      <button
        type="button"
        aria-busy={busy === "push"}
        aria-label={`Push ${plural(remote.unpushed, "commit")}`}
        data-tip={`To ${remote.name}`}
        onClick={() => void committing.push()}
        className={`${isPrimary ? PRIMARY_CLASS : BUTTON_CLASS} shrink-0 tabular-nums pointer-coarse:h-10`}
      >
        <EditIcon name="push" className="h-3.5 w-3.5" />
        {isSlow ? "Pushing" : `Push ${remote.unpushed}`}
        {!isSlow && (
          <span className={isPrimary ? "-ml-1" : "-ml-1 max-sm:hidden"}>
            {remote.unpushed === 1 ? "commit" : "commits"}
          </span>
        )}
      </button>
    );
  }
  // The links are those of the one that is called so
  const url =
    remote.isPushed && remote.name === "origin" ? getRequestUrl(manifest.links, branch) : undefined;
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={`${isPrimary ? PRIMARY_CLASS : `${BUTTON_CLASS} max-sm:hidden`} shrink-0`}
    >
      Open a {manifest.links?.provider === "gitlab" ? "merge" : "pull"} request
      <Icon name="external" className={`h-3.5 w-3.5 ${isPrimary ? "" : "text-faint"}`} />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
