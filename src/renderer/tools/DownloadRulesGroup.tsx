import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  describeRule,
  MAX_RULE_FOLDER_CHARS,
  RULES_GROUP_TITLE,
  validateDownloadRule,
  type DownloadRule,
} from '@shared/hive/tools/downloadRules';
import { Button, IconButton } from '@renderer/components/Button';
import { SettingRow, SettingsGroup } from '@renderer/components/forms';
import { useSetter, useView } from '@renderer/settings/context';

const INPUT_CLASS =
  'h-9 min-w-0 rounded-control border border-line bg-sunken px-3 text-[14px] text-fg placeholder:text-fg-faint disabled:opacity-50';

const keyOf = (rule: DownloadRule): string =>
  `${rule.folder}|${rule.extensions.join(',')}|${rule.nameContains.join(',')}`;

function RuleRow({
  rule,
  position,
  onUp,
  onRemove,
  arrived,
  onLeave,
}: {
  rule: DownloadRule;
  /** From 1: the order in which the rules are tried. */
  position: number;
  /** Absent for the first rule, which has nowhere to go. */
  onUp: (() => void) | undefined;
  onRemove: () => void;
  /** The move that brought a rule to this place: the arrow takes the focus, so that the same key moves the rule again. */
  arrived: object | null;
  /** The focus that a move gave to the arrow has left it. */
  onLeave: () => void;
}) {
  const up = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (arrived !== null) up.current?.focus();
  }, [arrived]);

  return (
    <SettingRow label={`${String(position)}. ${rule.folder}`} description={describeRule(rule)}>
      <div className="flex items-center gap-1">
        <IconButton
          ref={up}
          icon="chevron-up"
          size="sm"
          label={`Move the rule for ${rule.folder} up`}
          // At the top it only says that it is disabled while a move has its focus on it: a disabled button drops the focus.
          disabled={onUp === undefined && arrived === null}
          aria-disabled={onUp === undefined || undefined}
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
          onBlur={arrived === null ? undefined : onLeave}
          onClick={onUp}
        />
        <IconButton
          icon="trash-can"
          size="sm"
          label={`Remove the rule for ${rule.folder}`}
          onClick={onRemove}
        />
      </div>
    </SettingRow>
  );
}

function AddRule({
  rules,
  onAdd,
}: {
  rules: readonly DownloadRule[];
  onAdd: (rule: DownloadRule) => void;
}) {
  const [folder, setFolder] = useState('');
  const [extensions, setExtensions] = useState('');
  const [words, setWords] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const result = validateDownloadRule({ folder, extensions, words }, rules);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setProblem(null);
    onAdd(result.rule);
    setFolder('');
    setExtensions('');
    setWords('');
  };

  return (
    <SettingRow
      label="Add a rule"
      description="The folder of Downloads that the files go to, and which files: their kinds (pdf, docx), words that their names have, or both."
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
          aria-label="Folder"
          placeholder="Folder, e.g. Invoices"
          value={folder}
          maxLength={MAX_RULE_FOLDER_CHARS}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setFolder(event.target.value)}
          className={`${INPUT_CLASS} w-[170px]`}
        />
        <input
          type="text"
          aria-label="Kinds of file (optional)"
          placeholder="Kinds, e.g. pdf, docx"
          value={extensions}
          maxLength={120}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setExtensions(event.target.value)}
          className={`${INPUT_CLASS} w-[170px]`}
        />
        <input
          type="text"
          aria-label="Words in the name (optional)"
          placeholder="Words in the name, e.g. invoice, receipt"
          value={words}
          maxLength={240}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setWords(event.target.value)}
          className={`${INPUT_CLASS} w-[250px]`}
        />
        <Button type="submit" size="sm" variant="primary" icon="plus">
          Add rule
        </Button>
      </form>
    </SettingRow>
  );
}

/** Where the files of Downloads go: the rules that the user wrote, tried in order, before the kind of file. */
export function DownloadRulesGroup() {
  const { tools } = useView();
  const setTools = useSetter('tools');
  const rules = tools.downloadRules;
  const [arrival, setArrival] = useState<{ at: number } | null>(null);
  const save = (next: readonly DownloadRule[]): void => {
    setTools('downloadRules', [...next]);
  };
  const moveUp = (index: number): void => {
    const next = [...rules];
    const [moved] = next.splice(index, 1);
    if (moved !== undefined) next.splice(index - 1, 0, moved);
    save(next);
    setArrival({ at: index - 1 });
  };
  // A row keeps its key when its rule is moved, so that it goes with the rule; two equal rules have two keys.
  const seen = new Map<string, number>();
  const rows = rules.map((rule, index) => {
    const same = keyOf(rule);
    const nth = seen.get(same) ?? 0;
    seen.set(same, nth + 1);
    return (
      <RuleRow
        key={`${same}|${String(nth)}`}
        rule={rule}
        position={index + 1}
        onUp={
          index === 0
            ? undefined
            : () => {
                moveUp(index);
              }
        }
        onRemove={() => {
          save(rules.filter((_, at) => at !== index));
        }}
        arrived={arrival?.at === index ? arrival : null}
        onLeave={() => {
          setArrival(null);
        }}
      />
    );
  });

  return (
    <SettingsGroup
      title={RULES_GROUP_TITLE}
      footer={
        <>
          When you say “organize my downloads”, a file that fits a rule goes to the folder of the
          first rule that it fits, and every other file goes by its kind. Say “organize my downloads
          by type” to leave the rules out. A rule can only name a folder inside Downloads.
          {tools.fileChanges ? null : (
            <span> They are used when “Organize files and folders” is on.</span>
          )}
        </>
      }
    >
      {rules.length === 0 ? (
        <SettingRow
          label="No rules yet"
          description="Without a rule, Downloads is sorted by the kind of each file."
        />
      ) : (
        rows
      )}
      <AddRule rules={rules} onAdd={(rule) => save([...rules, rule])} />
    </SettingsGroup>
  );
}
