import { useMemo, useRef, useState } from 'react';
import { Camera, Loader2, UserRound } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

export function getAvatarUrl(user: { user_metadata?: Record<string, unknown> } | null | undefined): string {
  const metadata = (user?.user_metadata || {}) as Record<string, unknown>;
  const value = metadata.avatar_url || metadata.picture;
  return typeof value === 'string' ? value : '';
}

interface ProfilePhotoProps {
  /** Diameter in pixels (default 96). */
  size?: number;
  /** Show the upload/change controls. */
  editable?: boolean;
  className?: string;
}

/**
 * Profile photo: renders the avatar stored in the auth user metadata and,
 * when editable, uploads a new image to the public `avatars` bucket and
 * saves its URL back to the user metadata so every session picks it up.
 */
export default function ProfilePhoto({ size = 96, editable = false, className }: ProfilePhotoProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const avatarUrl = getAvatarUrl(user);
  const initials = useMemo(() => {
    const metadata = (user?.user_metadata || {}) as Record<string, unknown>;
    const source = String(metadata.full_name || metadata.name || user?.email || '?').trim();
    return source
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || '')
      .join('') || '?';
  }, [user]);

  const handleFile = async (file: File) => {
    if (!user) return;
    if (!ALLOWED.includes(file.type)) {
      toast({ title: 'Unsupported image', description: 'Please choose a JPG, PNG or WebP image.', variant: 'destructive' });
      return;
    }
    if (file.size > MAX_BYTES) {
      toast({ title: 'Image too large', description: 'Please choose an image under 5 MB.', variant: 'destructive' });
      return;
    }

    setUploading(true);
    try {
      const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `${user.id}/avatar.${extension}`;
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(path, file, { upsert: true, contentType: file.type });
      if (uploadError) throw uploadError;

      const { data: publicUrlData } = supabase.storage.from('avatars').getPublicUrl(path);
      const publicUrl = `${publicUrlData.publicUrl}?v=${Date.now()}`;

      const { error: updateError } = await supabase.auth.updateUser({
        data: { avatar_url: publicUrl, picture: publicUrl },
      });
      if (updateError) throw updateError;

      toast({ title: 'Photo updated', description: 'Your profile photo is now visible across the app.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not upload the photo.';
      toast({ title: 'Upload failed', description: message, variant: 'destructive' });
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className={cn('flex flex-col items-center gap-3', className)}>
      <div
        className="relative rounded-full overflow-hidden bg-muted ring-2 ring-border flex items-center justify-center flex-shrink-0"
        style={{ width: size, height: size }}
      >
        {avatarUrl ? (
          <img src={avatarUrl} alt="Profile photo" className="w-full h-full object-cover" />
        ) : (
          <span className="flex items-center justify-center w-full h-full text-muted-foreground" aria-hidden="true">
            {initials ? <span className="font-semibold" style={{ fontSize: size * 0.34 }}>{initials}</span> : <UserRound style={{ width: size * 0.5, height: size * 0.5 }} />}
          </span>
        )}
        {uploading && (
          <div className="absolute inset-0 bg-background/70 flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-primary" />
          </div>
        )}
      </div>

      {editable && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleFile(file);
            }}
          />
          <Button type="button" variant="outline" size="sm" disabled={uploading} onClick={() => inputRef.current?.click()}>
            {uploading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Camera className="w-4 h-4 mr-2" />}
            {uploading ? 'Uploading...' : avatarUrl ? 'Change photo' : 'Upload photo'}
          </Button>
          <p className="text-xs text-muted-foreground text-center">JPG, PNG or WebP · up to 5 MB</p>
        </>
      )}
    </div>
  );
}
