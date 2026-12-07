import {
  createIcons,
  PencilRuler,
  Globe,
  LibraryBig,
  CloudUpload,
  Lock,
  Heart,
  Trash2,
  FolderOpen,
  Columns3,
  Rows3,
  Target,
  CircleDot,
  Repeat,
  Circle,
  MoveVertical,
  MoveHorizontal,
  Layers,
  Dices,
  RotateCcw,
  Hash,
  Type,
  Ruler,
  ALargeSmall,
  ArrowDownToLine,
} from 'lucide';

// Converts every <i data-lucide="..."> in the document into an inline SVG.
// Call again after injecting dynamic markup (library cards etc.).
export function refreshIcons() {
  createIcons({
    icons: {
      PencilRuler, Globe, LibraryBig, CloudUpload, Lock, Heart, Trash2, FolderOpen,
      Columns3, Rows3, Target, CircleDot, Repeat, Circle, MoveVertical, MoveHorizontal,
      Layers, Dices, RotateCcw, Hash, Type, Ruler, ALargeSmall, ArrowDownToLine,
    },
  });
}
