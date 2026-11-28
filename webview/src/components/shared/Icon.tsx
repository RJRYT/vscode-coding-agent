import {
  ArrowLeft,
  RefreshCw,
  Plus,
  Settings,
  ArrowUp,
  Square,
  Copy,
  Trash2,
  Pencil,
  Check,
  X,
  Zap,
  Brain,
  Search,
  RotateCcw,
  Bold,
  Italic,
  Code2,
  List,
  Link2,
  ChevronRight,
  type LucideIcon,
} from 'lucide-react';
const icons: Record<string, LucideIcon> = {
  back: ArrowLeft,
  refresh: RefreshCw,
  plus: Plus,
  settings: Settings,
  send: ArrowUp,
  stop: Square,
  copy: Copy,
  trash: Trash2,
  edit: Pencil,
  check: Check,
  close: X,
  bolt: Zap,
  brain: Brain,
  search: Search,
  retry: RotateCcw,
  bold: Bold,
  italic: Italic,
  code: Code2,
  list: List,
  link: Link2,
  chevronRight: ChevronRight,
};
export function Icon({
  name,
  size = 16,
  ...props
}: {
  name: string;
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  const Component = icons[name] || Search;
  return <Component size={size} strokeWidth={1.8} aria-hidden="true" {...props} />;
}
