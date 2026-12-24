import { GripVertical, Hash } from "lucide-react";

import { useIntl } from "@/i18n";
import {
  arrayMove, closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, SortableContext, CSS,
  useSensor, useSensors, useSortable, verticalListSortingStrategy,
} from "@/lib/sortable";
import { cn } from "@/lib/utils";

function Row({ id, name }: { id: string; name: string }) {
  const intl = useIntl();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("flex items-center gap-2 bg-foreground/5 pr-3 clip-corner-lg", isDragging && "relative z-10 bg-accent")}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={intl.formatMessage(
          { id: "channelOrderList.move", defaultMessage: "Move #{name}. Use the arrow keys, or drag." },
          { name },
        )}
        className="flex h-9 w-9 shrink-0 cursor-grab items-center justify-center text-muted-foreground hover:text-foreground active:cursor-grabbing touch:size-11"
      >
        <GripVertical className="size-4" />
      </button>
      <Hash className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate text-sm">{name}</span>
    </li>
  );
}

/** Channels to put in order, by dragging or with the arrow keys. */
export function ChannelOrderList({ ids, nameOf, onChange }: {
  ids: string[];
  nameOf: (id: string) => string;
  onChange: (ids: string[]) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    onChange(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className="space-y-1">
          {ids.map((id) => <Row key={id} id={id} name={nameOf(id)} />)}
        </ul>
      </SortableContext>
    </DndContext>
  );
}
