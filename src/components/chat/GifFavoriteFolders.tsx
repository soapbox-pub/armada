import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowLeft, Check, Folder, FolderPlus, Pencil, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { GifResult } from '@/hooks/useGifSearch';
import { FAVORITE_GIF_FOLDER_MAX, type FavoriteGifFilter } from '@/hooks/useFavoriteGifs';
import { common } from '@/i18n/common';
import { cn } from '@/lib/utils';
import { FormattedMessage, useIntl } from '@/i18n';

/** Escape cancels the field rather than reaching the composer, which would close the picker. */
function stopEscape(e: KeyboardEvent, onCancel?: () => void) {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  e.preventDefault();
  onCancel?.();
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex shrink-0 items-center gap-1 px-2.5 py-1 touch:min-h-11 touch:px-3.5 text-xs font-medium clip-corner transition-colors max-w-[10rem]',
        active ? 'bg-primary text-primary-foreground' : 'bg-chrome text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** The favorites view's folder strip: All, each folder, Unsorted, and the open folder's rename/delete. */
export function FavoriteFolderChips({
  folders,
  filter,
  onFilter,
  unsortedCount,
  onRename,
  onDelete,
}: {
  folders: readonly string[];
  filter: FavoriteGifFilter;
  onFilter: (filter: FavoriteGifFilter) => void;
  unsortedCount: number;
  onRename: (from: string, to: string) => void;
  onDelete: (name: string) => void;
}) {
  const intl = useIntl();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  if (renaming !== null) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      if (draft.trim()) onRename(renaming, draft);
      setRenaming(null);
    };
    return (
      <form onSubmit={submit} className="flex items-center gap-1.5 px-3 pb-2">
        <Input
          autoFocus
          value={draft}
          maxLength={FAVORITE_GIF_FOLDER_MAX}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => stopEscape(e, () => setRenaming(null))}
          aria-label={intl.formatMessage({ id: 'gifPicker.folderName', defaultMessage: 'Folder name' })}
          className="h-9 touch:h-10 flex-1"
        />
        <Button type="submit" size="sm" disabled={!draft.trim()}>
          <FormattedMessage {...common.save} />
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(null)}>
          <FormattedMessage {...common.cancel} />
        </Button>
      </form>
    );
  }

  const open = filter.kind === 'folder' ? filter.name : null;
  const renameLabel = intl.formatMessage({ id: 'gifPicker.renameFolder', defaultMessage: 'Rename folder' });
  const deleteLabel = intl.formatMessage({ id: 'gifPicker.deleteFolder', defaultMessage: 'Delete folder' });
  return (
    <div className="flex items-center gap-1.5 px-3 pb-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <Chip active={filter.kind === 'all'} onClick={() => onFilter({ kind: 'all' })}>
          <FormattedMessage id="gifPicker.folderAll" defaultMessage="All" />
        </Chip>
        {folders.map((name) => (
          <Chip key={name} active={open === name} onClick={() => onFilter({ kind: 'folder', name })}>
            <Folder className="size-3 shrink-0" />
            <span className="truncate">{name}</span>
          </Chip>
        ))}
        {unsortedCount > 0 && (
          <Chip active={filter.kind === 'unsorted'} onClick={() => onFilter({ kind: 'unsorted' })}>
            <FormattedMessage id="gifPicker.folderUnsorted" defaultMessage="Unsorted" />
          </Chip>
        )}
      </div>
      {open !== null && (
        <>
          <button
            type="button"
            onClick={() => {
              setDraft(open);
              setRenaming(open);
            }}
            aria-label={renameLabel}
            title={renameLabel}
            className="flex size-7 touch:size-11 shrink-0 items-center justify-center clip-corner text-muted-foreground hover:bg-chrome hover:text-foreground"
          >
            <Pencil className="size-3.5" />
          </button>
          <button
            type="button"
            // Not destructive: the GIFs stay favorites, unsorted.
            onClick={() => {
              onDelete(open);
              onFilter({ kind: 'all' });
            }}
            aria-label={deleteLabel}
            title={deleteLabel}
            className="flex size-7 touch:size-11 shrink-0 items-center justify-center clip-corner text-muted-foreground hover:bg-chrome hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </button>
        </>
      )}
    </div>
  );
}

/** Pick a folder for one favorite, or name a new one. Inline: the composer closes the picker on a press outside it. */
export function MoveToFolderPanel({
  gif,
  folders,
  current,
  onMove,
  onClose,
}: {
  gif: GifResult;
  folders: readonly string[];
  current: string | undefined;
  onMove: (folder: string | undefined) => void;
  onClose: () => void;
}) {
  const intl = useIntl();
  const [draft, setDraft] = useState('');
  const pick = (folder: string | undefined) => {
    onMove(folder);
    onClose();
  };
  const option = (label: React.ReactNode, folder: string | undefined, key: string) => (
    <button
      key={key}
      type="button"
      onClick={() => pick(folder)}
      aria-pressed={current === folder}
      className="flex w-full items-center gap-2 px-3 py-2 touch:py-3 text-left text-sm clip-corner hover:bg-chrome"
    >
      {folder === undefined
        ? <span className="size-4 shrink-0" />
        : <Folder className="size-4 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {current === folder && <Check className="size-4 shrink-0 text-primary" />}
    </button>
  );

  return (
    <div className="flex flex-col gap-1 px-3 pb-3">
      <div className="flex items-center gap-2 pb-1">
        <button
          type="button"
          onClick={onClose}
          aria-label={intl.formatMessage(common.back)}
          className="flex size-8 touch:size-11 shrink-0 items-center justify-center clip-corner text-muted-foreground hover:bg-chrome hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
        </button>
        <p className="min-w-0 flex-1 truncate text-sm font-medium">
          <FormattedMessage
            id="gifPicker.moveGifToFolder"
            defaultMessage="Move “{title}” to"
            values={{ title: gif.title }}
          />
        </p>
      </div>
      {folders.map((name) => option(name, name, `f:${name}`))}
      {option(<FormattedMessage id="gifPicker.noFolder" defaultMessage="No folder" />, undefined, 'none')}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) pick(draft);
        }}
        className="flex items-center gap-1.5 pt-1"
      >
        <FolderPlus className="mx-1 size-4 shrink-0 text-muted-foreground" />
        <Input
          value={draft}
          maxLength={FAVORITE_GIF_FOLDER_MAX}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => stopEscape(e, onClose)}
          placeholder={intl.formatMessage({ id: 'gifPicker.newFolder', defaultMessage: 'New folder' })}
          aria-label={intl.formatMessage({ id: 'gifPicker.newFolder', defaultMessage: 'New folder' })}
          className="h-9 touch:h-10 flex-1"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={!draft.trim()}>
          <FormattedMessage {...common.create} />
        </Button>
      </form>
    </div>
  );
}
