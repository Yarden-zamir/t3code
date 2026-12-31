import {
  projectsForPicker,
  recentThreadsForPicker,
} from "@t3tools/client-runtime/state/fork-assistant";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { rem, useTextRoles } from "../../ui/typography.ts";
import type { AssistantTarget } from "./forkAssistantSend.ts";
import { useAssistantTheme } from "./useAssistantTheme.ts";

/** Fork: where the panel sends. Mounted only while open, so a press never builds these lists. */
export function ForkAssistantTargetPicker(props: {
  readonly target: AssistantTarget | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environmentLabel: (environmentId: EnvironmentId) => string;
  readonly showsEnvironment: boolean;
  readonly onPick: (target: AssistantTarget) => void;
}) {
  const theme = useAssistantTheme();
  const m = useMessages();
  const size = useTextRoles();
  const [query, setQuery] = useState("");
  const { target, environmentLabel } = props;
  const threads = recentThreadsForPicker(props.threads, query, environmentLabel);
  const projects = projectsForPicker(props.projects, props.threads, query, environmentLabel);
  const projectTitles = new Map(
    props.projects.map((project) => [`${project.environmentId}:${project.id}`, project.title]),
  );
  const place = (environmentId: EnvironmentId, projectTitle?: string) =>
    [projectTitle, props.showsEnvironment ? environmentLabel(environmentId) : ""]
      .filter(Boolean)
      .join(" · ");
  return (
    <View layout={{ gap: 8, flex: 1 }}>
      <View
        style={{
          background: theme.inputBackground,
          borderColor: theme.inputBorder,
          cornerRadius: 23,
        }}
        layout={{ paddingLeft: 16, paddingRight: 16, borderWidth: 1 }}
      >
        <TextInput
          verbatim
          fontSize={size("body")}
          placeholder={m(msg("Search threads and projects"))}
          onTextChanged={(change) => setQuery(change.text)}
        />
      </View>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingBottom: 8 }}>
          {threads.length > 0 ? <SectionLabel label={m(msg("Recent threads"))} /> : null}
          {threads.map((thread) => (
            <TargetRow
              key={`thread:${thread.environmentId}:${thread.id}`}
              icon="text.bubble"
              title={thread.title.trim() || m(msg("Untitled thread"))}
              subtitle={place(
                thread.environmentId,
                projectTitles.get(`${thread.environmentId}:${thread.projectId}`),
              )}
              selected={
                target?.type === "thread" &&
                target.thread.environmentId === thread.environmentId &&
                target.thread.id === thread.id
              }
              onPress={() => props.onPick({ type: "thread", thread })}
            />
          ))}
          {projects.length > 0 ? <SectionLabel label={m(msg("New thread in"))} /> : null}
          {projects.map((project) => (
            <TargetRow
              key={`project:${project.environmentId}:${project.id}`}
              icon="folder"
              title={project.title}
              subtitle={place(project.environmentId)}
              selected={
                target?.type === "project" &&
                target.project.environmentId === project.environmentId &&
                target.project.id === project.id
              }
              onPress={() => props.onPick({ type: "project", project })}
            />
          ))}
          {threads.length === 0 && projects.length === 0 ? (
            <SectionLabel label={m(msg("Nothing matches."))} />
          ) : null}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}

function SectionLabel(props: { readonly label: string }) {
  const theme = useAssistantTheme();
  const size = useTextRoles();
  return (
    <Text
      fontSize={size("footnote")}
      fontWeight="medium"
      color={theme.muted}
      layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 10, paddingBottom: 4 }}
    >
      {props.label}
    </Text>
  );
}

function TargetRow(props: {
  readonly icon: string;
  readonly title: string;
  readonly subtitle: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useAssistantTheme();
  const size = useTextRoles();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 48,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 6,
        paddingBottom: 6,
      }}
      style={{ cornerRadius: rem(1) }}
    >
      <Icon name={props.icon} size={18} color={theme.iconMuted} />
      <View layout={{ flex: 1, gap: 1 }}>
        <Text fontSize={size("body")} color={theme.foreground} numberOfLines={1}>
          {props.title}
        </Text>
        {props.subtitle === "" ? null : (
          <Text fontSize={size("footnote")} color={theme.muted} numberOfLines={1}>
            {props.subtitle}
          </Text>
        )}
      </View>
      {props.selected ? <Icon name="checkmark" size={18} color={theme.primaryText} /> : null}
    </Pressable>
  );
}
