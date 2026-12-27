import * as React from "react";
import { useLocation } from "react-router-dom";

import { preferExpressions } from "../conditionView";
import { useRevision } from "../context/CatalogContext";
import type { Editorial } from "../editable";
import "./editorial.css";
import { endWalk, onArrive, onArrowKey } from "./arrows";
import { GivenControl, MutationControl } from "./changes";
import { AssertionControl, MoreControl } from "./assertions";
import { CheckControl } from "./checks";
import { EmbedControl, SelectionControl } from "./records";
import { ChangesPage, Uncommitted } from "./changesPage";
import { ClipboardLayer } from "./clipboard";
import { getCommands, getShortcuts } from "./commands";
import { CompositionControl } from "./composition";
import { CommitBar } from "./CommitBar";
import { ConditionsControl } from "./conditions";
import { CreateControl, CreateDialog } from "./create";
import { DeadlineControl, FactControl, FactsControl, TargetsControl } from "./facts";
import { ActionsControl, KeyControl } from "./header";
import { EnabledControl, VariationControl, WeightControl, WeightsControl } from "./outcome";
import { PercentageControl } from "./rollout";
import { QueryControl, useQueryDraft, useUnsaved } from "./query";
import { SettingControl } from "./ownVariables";
import { CHANGES_ROUTE } from "./routes";
import { AddControl, EnvironmentControl, RowControl } from "./rows";
import { SaveBar, useAskBefore } from "./SaveBar";
import { SourceControl } from "./source";
import { ConfigProvider, drafts, ShownDefinition, useDraft, useSettled } from "./state";
import { StructureControl } from "./structure";
import { NameControl, TextControl } from "./texts";
import { Recent, UnsavedIn } from "./Unsaved";
import { IssueValuesControl } from "./issueValues";
import { TypeControl, ValueControl } from "./variables";
import { VersionControl } from "./version";

preferExpressions();

/** Around everything: the project's settings, and drafts that follow what others change */
function Provider(props: { children: React.ReactNode }) {
  const revision = useRevision();
  React.useEffect(() => drafts.refresh(), [revision]);

  React.useEffect(() => {
    // Another window of the same Catalog saved something, or changed what is to be saved
    window.addEventListener("storage", drafts.hear);
    return () => window.removeEventListener("storage", drafts.hear);
  }, []);

  return <ConfigProvider>{props.children}</ConfigProvider>;
}

function Page(props: { children?: React.ReactNode }) {
  const { pathname } = useLocation();
  useAskBefore();
  React.useEffect(() => {
    document.addEventListener("keydown", onArrowKey);
    document.addEventListener("focusin", onArrive);
    document.addEventListener("pointerdown", endWalk);
    return () => {
      document.removeEventListener("keydown", onArrowKey);
      document.removeEventListener("focusin", onArrive);
      document.removeEventListener("pointerdown", endWalk);
    };
  }, []);
  return (
    <div className="flex min-h-[calc(100vh-7.25rem)] flex-col">
      <div className="flex-1">{props.children}</div>
      {pathname === CHANGES_ROUTE ? <CommitBar /> : <SaveBar />}
      <ClipboardLayer />
      <CreateDialog />
    </div>
  );
}

export const editorial: Editorial = {
  Provider,
  useDraft,
  useQueryDraft,
  useUnsaved,
  useSettled,
  getCommands,
  getShortcuts,
  controls: {
    page: Page,
    uncommitted: Uncommitted,
    changes: ChangesPage,
    definition: ShownDefinition,
    recent: Recent,
    create: CreateControl,
    key: KeyControl,
    actions: ActionsControl,
    source: SourceControl,
    version: VersionControl,
    facts: FactsControl,
    fact: FactControl,
    targets: TargetsControl,
    deadline: DeadlineControl,
    environment: EnvironmentControl,
    unsavedIn: UnsavedIn,
    text: TextControl,
    name: NameControl,
    row: RowControl,
    add: AddControl,
    conditions: ConditionsControl,
    percentage: PercentageControl,
    enabled: EnabledControl,
    variation: VariationControl,
    weights: WeightsControl,
    weight: WeightControl,
    value: ValueControl,
    mutation: MutationControl,
    issueValues: IssueValuesControl,
    given: GivenControl,
    setting: SettingControl,
    type: TypeControl,
    structure: StructureControl,
    assertion: AssertionControl,
    more: MoreControl,
    check: CheckControl,
    selection: SelectionControl,
    embed: EmbedControl,
    composition: CompositionControl,
    query: QueryControl,
  },
};
