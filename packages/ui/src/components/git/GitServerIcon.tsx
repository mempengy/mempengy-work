import { Server } from 'lucide-react';
import { gitProviderView } from '@/contrib-host/registry';

/** The icon of a git server's provider, as the provider's feature draws it. A provider no feature here draws gets a plain server. */
export function GitServerIcon({ providerId, size = 16, className }: { providerId: string; size?: number; className?: string }) {
  const Icon = gitProviderView(providerId)?.icon ?? Server;

  return <Icon size={size} className={className} />;
}
