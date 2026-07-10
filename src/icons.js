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
} from 'lucide';

// Converts every <i data-lucide="..."> in the document into an inline SVG.
// Call again after injecting dynamic markup (library cards etc.).
export function refreshIcons() {
  createIcons({
    icons: { PencilRuler, Globe, LibraryBig, CloudUpload, Lock, Heart, Trash2, FolderOpen },
  });
}
