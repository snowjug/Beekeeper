import { useState, type FormEvent } from 'react';
import { BUILTIN_BLOCKED_APPS, type AppAccess, type AppRule } from '@shared/guardian/policy';
import { Button, IconButton } from '@renderer/components/Button';
import { SelectField, SettingRow, SettingsGroup } from '@renderer/components/forms';
import { useSectionUpdater, useView } from '../../context';
import {
  ACCESS_OPTIONS,
  isAppAccess,
  removeRule,
  upsertRule,
  validateRule,
} from '../../lib/guardian';

const INPUT_CLASS =
  'h-9 min-w-0 rounded-control border border-line bg-sunken px-3 text-[14px] text-fg placeholder:text-fg-faint disabled:opacity-50';

function ruleName(rule: AppRule): string {
  return rule.title ? `${rule.app}, window title contains "${rule.title}"` : rule.app;
}

function RuleRow({
  rule,
  onChange,
  onRemove,
}: {
  rule: AppRule;
  onChange: (access: AppAccess) => void;
  onRemove: () => void;
}) {
  return (
    <SettingRow
      label={rule.app}
      description={rule.title ? `Only windows whose title contains "${rule.title}".` : undefined}
    >
      <div className="flex items-center gap-2">
        <SelectField
          label={`Access for ${ruleName(rule)}`}
          value={rule.access}
          options={ACCESS_OPTIONS}
          onChange={(value) => {
            if (isAppAccess(value)) onChange(value);
          }}
        />
        <IconButton
          icon="trash-can"
          size="sm"
          label={`Remove the rule for ${ruleName(rule)}`}
          onClick={onRemove}
        />
      </div>
    </SettingRow>
  );
}

function AddRule({ rules, onAdd }: { rules: readonly AppRule[]; onAdd: (rule: AppRule) => void }) {
  const [app, setApp] = useState('');
  const [title, setTitle] = useState('');
  const [access, setAccess] = useState<AppAccess>('ask');
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const result = validateRule({ app, title, access }, rules);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setProblem(null);
    onAdd(result.rule);
    setApp('');
    setTitle('');
  };

  return (
    <SettingRow
      label="Add a rule"
      description="A program name, e.g. notepad."
      more="A program name as Windows shows it, for example notepad or chrome. Add part of a window title to limit the rule to those windows."
      stacked
      below={
        problem ? (
          <p role="alert" className="text-[12.5px] leading-[18px] text-danger">
            {problem}
          </p>
        ) : undefined
      }
    >
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          aria-label="Program"
          placeholder="Program, e.g. notepad"
          value={app}
          maxLength={80}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setApp(event.target.value)}
          className={`${INPUT_CLASS} w-[190px]`}
        />
        <input
          type="text"
          aria-label="Window title contains (optional)"
          placeholder="Window title contains (optional)"
          value={title}
          maxLength={80}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setTitle(event.target.value)}
          className={`${INPUT_CLASS} w-[240px]`}
        />
        <SelectField
          label="Access for the new rule"
          value={access}
          options={ACCESS_OPTIONS}
          onChange={(value) => {
            if (isAppAccess(value)) setAccess(value);
          }}
        />
        <Button type="submit" size="sm" variant="primary" icon="plus">
          Add rule
        </Button>
      </form>
    </SettingRow>
  );
}

/** Per program: never touch it, ask first, or allow it. The programs that are always off limits are listed. */
export function AppRulesGroup() {
  const { guardian } = useView();
  const update = useSectionUpdater('guardian');
  const rules = guardian.appRules;

  return (
    <SettingsGroup
      title="Apps"
      more="These rules are for what a task does: a command you give yourself, such as “open Notepad”, is your own order and is not held to them. “Allowed” only matters at the levels that run small steps on their own. A step that sends, deletes, pays or powers off always asks, whatever the rule says."
    >
      {rules.length === 0 ? (
        <SettingRow label="No rules yet" description="The level above applies." />
      ) : (
        rules.map((rule) => (
          <RuleRow
            key={`${rule.app}|${rule.title ?? ''}`}
            rule={rule}
            onChange={(access) => update({ appRules: upsertRule(rules, { ...rule, access }) })}
            onRemove={() => update({ appRules: removeRule(rules, rule) })}
          />
        ))
      )}
      <AddRule rules={rules} onAdd={(rule) => update({ appRules: upsertRule(rules, rule) })} />
      <SettingRow
        label="Always off limits"
        description="Password managers, terminals, Task Manager and more."
        more="Password managers, Windows security prompts, Task Manager, the registry editor and the command line are never touched or captured by a task, whatever the rules say."
        below={
          <details>
            <summary className="cursor-pointer text-[12.5px] text-accent-text">
              Show the list
            </summary>
            <p className="mt-1 text-[12.5px] leading-[18px] text-fg-muted">
              {BUILTIN_BLOCKED_APPS.join(', ')}
            </p>
          </details>
        }
      />
    </SettingsGroup>
  );
}
