import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import PageHeader from '@/components/PageHeader';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { Plus, X, Save, Briefcase, GraduationCap, Award, Star, Pencil, Trash2, Zap, FileText, Loader2, Sparkles, Linkedin, RotateCcw, Camera } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import EmptyState from '@/components/EmptyState';
import EmploymentModal from '@/components/EmploymentModal';
import EducationModal from '@/components/EducationModal';
import CertificationModal from '@/components/CertificationModal';
import ProofPointModal from '@/components/ProofPointModal';
import ProfileStrengthMeter from '@/components/ProfileStrengthMeter';
import { syncCandidateProfile } from '@/lib/candidate-profile-sync';
import { getSupabaseFunctionErrorMessage } from '@/lib/supabase-function-errors';

interface ProfileData {
  photo_url: string;
  full_name: string;
  headline: string;
  summary: string;
  location: string;
  country: string;
  visa_status: string;
  work_authorization: string;
  remote_preference: string;
  desired_salary_min: number;
  desired_salary_max: number;
  desired_salary_currency: string;
  desired_seniority: string;
  desired_titles: string[];
  linkedin_url: string;
  github_url: string;
  portfolio_url: string;
  phone: string;
  email: string;
}

const Profile = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [profile, setProfile] = useState<ProfileData>({
    photo_url: '',
    full_name: '', headline: '', summary: '', location: '', country: '',
    visa_status: '', work_authorization: '', remote_preference: 'flexible',
    desired_salary_min: 0, desired_salary_max: 0, desired_salary_currency: 'USD',
    desired_seniority: '', desired_titles: [], linkedin_url: '', github_url: '', portfolio_url: '',
    phone: '', email: '',
  });
  const [newDesiredTitle, setNewDesiredTitle] = useState('');
  const [skills, setSkills] = useState<any[]>([]);
  const [newSkill, setNewSkill] = useState('');
  const [employment, setEmployment] = useState<any[]>([]);
  const [education, setEducation] = useState<any[]>([]);
  const [certifications, setCertifications] = useState<any[]>([]);
  const [proofPoints, setProofPoints] = useState<any[]>([]);

  // Modal state
  const [empModal, setEmpModal] = useState<{ open: boolean; item?: any }>({ open: false });
  const [eduModal, setEduModal] = useState<{ open: boolean; item?: any }>({ open: false });
  const [certModal, setCertModal] = useState<{ open: boolean; item?: any }>({ open: false });
  const [proofModal, setProofModal] = useState<{ open: boolean; item?: any }>({ open: false });

  // CV extraction state
  const [cvPickerOpen, setCvPickerOpen] = useState(false);
  const [cvDocuments, setCvDocuments] = useState<any[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [loadingCvs, setLoadingCvs] = useState(false);

  // LinkedIn import state
  const [linkedinDialogOpen, setLinkedinDialogOpen] = useState(false);
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [linkedinText, setLinkedinText] = useState('');
  const [importingLinkedin, setImportingLinkedin] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const clearProfile = async () => {
    if (!user) return;
    setClearing(true);
    try {
      await Promise.all([
        supabase.from('profiles_v2').update({
          full_name: '', headline: '', summary: '', email: '', phone: '',
          location: '', country: '', visa_status: '', work_authorization: '',
          desired_titles: [], desired_industries: [], desired_seniority: '',
          desired_salary_min: 0, desired_salary_max: 0, linkedin_url: '',
          github_url: '', portfolio_url: '',
        }).eq('user_id', user.id),
        supabase.from('profile_skills').delete().eq('user_id', user.id),
        supabase.from('employment_history').delete().eq('user_id', user.id),
        supabase.from('education_history').delete().eq('user_id', user.id),
        supabase.from('certifications').delete().eq('user_id', user.id),
        supabase.from('proof_points').delete().eq('user_id', user.id),
        supabase.from('user_preferences').delete().eq('user_id', user.id).eq('key', 'profile_photo_url'),
      ]);
      setProfile({
        photo_url: '',
        full_name: '', headline: '', summary: '', location: '', country: '',
        visa_status: '', work_authorization: '', remote_preference: 'flexible',
        desired_salary_min: 0, desired_salary_max: 0, desired_salary_currency: 'USD',
        desired_seniority: '', desired_titles: [], linkedin_url: '', github_url: '', portfolio_url: '',
        phone: '', email: '',
      });
      setSkills([]);
      setEmployment([]);
      setEducation([]);
      setCertifications([]);
      setProofPoints([]);
      toast({ title: 'Profile cleared', description: 'All profile data has been removed. You can start fresh.' });
    } catch (err: any) {
      toast({ title: 'Clear failed', description: err.message, variant: 'destructive' });
    }
    setClearing(false);
  };

  const handlePhotoSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !user) return;
    if (!file.type.startsWith('image/')) {
      toast({ title: 'Invalid file', description: 'Please choose an image file.', variant: 'destructive' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: 'Photo too large', description: 'Please choose an image under 5 MB.', variant: 'destructive' });
      return;
    }

    setUploadingPhoto(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = dataUrl;
      });

      // Resize and normalise to JPEG so the PDF/DOCX generators can embed it directly.
      const maxDimension = 800;
      const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not process this image');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      const photoUrl = canvas.toDataURL('image/jpeg', 0.88);
      const { error } = await supabase.from('user_preferences').upsert(
        { user_id: user.id, key: 'profile_photo_url', value: photoUrl },
        { onConflict: 'user_id,key' },
      );
      if (error) throw error;

      // Publish the same image as the account avatar so it appears in the app
      // header and profile menu (the data URL above is only for CV documents).
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
      if (blob) {
        const avatarPath = `${user.id}/avatar.jpg`;
        const { error: storageError } = await supabase.storage
          .from('avatars')
          .upload(avatarPath, blob, { upsert: true, contentType: 'image/jpeg' });
        if (!storageError) {
          const { data: publicUrlData } = supabase.storage.from('avatars').getPublicUrl(avatarPath);
          const avatarUrl = `${publicUrlData.publicUrl}?v=${Date.now()}`;
          await supabase.auth.updateUser({ data: { avatar_url: avatarUrl, picture: avatarUrl } });
        }
      }

      setProfile(prev => ({ ...prev, photo_url: photoUrl }));
      toast({ title: 'Photo uploaded', description: 'Your photo will appear on tailored CVs.' });
    } catch (err: any) {
      toast({ title: 'Photo upload failed', description: err?.message || 'Please try again.', variant: 'destructive' });
    } finally {
      setUploadingPhoto(false);
    }
  };

  const removePhoto = async () => {
    if (!user) return;
    setUploadingPhoto(true);
    try {
      const { error } = await supabase.from('user_preferences').delete().eq('user_id', user.id).eq('key', 'profile_photo_url');
      if (error) throw error;
      await supabase.storage.from('avatars').remove([`${user.id}/avatar.jpg`]);
      await supabase.auth.updateUser({ data: { avatar_url: null, picture: null } });
      setProfile(prev => ({ ...prev, photo_url: '' }));
      toast({ title: 'Photo removed' });
    } catch (err: any) {
      toast({ title: 'Could not remove photo', description: err?.message || 'Please try again.', variant: 'destructive' });
    } finally {
      setUploadingPhoto(false);
    }
  };

  const importFromLinkedin = async () => {
    if (!user) return;
    const trimmedText = linkedinText.trim();
    const trimmedUrl = linkedinUrl.trim();
    if (!trimmedText && !trimmedUrl) {
      toast({
        title: 'LinkedIn content is required',
        description: 'Paste your LinkedIn profile text or provide a LinkedIn profile URL so the importer can fetch and extract your data.',
        variant: 'destructive',
      });
      return;
    }
    setImportingLinkedin(true);
    toast({
      title: 'Importing from LinkedIn...',
      description: trimmedUrl
        ? 'The importer is fetching and parsing your LinkedIn profile. This may take a moment.'
        : 'AI is parsing your pasted LinkedIn profile text. This may take a moment.',
    });

    try {
      const { data, error } = await supabase.functions.invoke('scrape-linkedin', { body: { linkedin_text: trimmedText || undefined, linkedin_url: trimmedUrl || undefined } });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (!data?.parsed) throw new Error('No data extracted');

      const p = data.parsed;

      setProfile(prev => ({
        ...prev,
        full_name: p.full_name || prev.full_name,
        headline: p.headline || prev.headline,
        summary: p.summary || prev.summary,
        location: p.location || prev.location,
        country: p.country || prev.country,
        linkedin_url: p.linkedin_url || prev.linkedin_url,
        desired_titles: p.desired_titles?.length ? p.desired_titles : prev.desired_titles,
      }));

      if (p.skills?.length) {
        const existingNames = new Set(skills.map((s: any) => s.skill_name.toLowerCase()));
        const newSkills = p.skills.filter((s: string) => !existingNames.has(s.toLowerCase()));
        if (newSkills.length) {
          const { data: insertedSkills } = await supabase.from('profile_skills')
            .insert(newSkills.map((s: string) => ({ user_id: user.id, skill_name: s }))).select();
          if (insertedSkills) setSkills(prev => [...prev, ...insertedSkills]);
        }
      }

      if (p.employment?.length) {
        for (const emp of p.employment) {
          const { data: inserted } = await supabase.from('employment_history').insert({
            user_id: user.id, title: emp.title || 'Untitled', company: emp.company || 'Unknown',
            location: emp.location || null, start_date: emp.start_date || '2020-01-01',
            end_date: emp.end_date || null, is_current: emp.is_current || false,
            description: emp.description || null, achievements: emp.achievements || null,
          }).select().single();
          if (inserted) setEmployment(prev => [inserted, ...prev]);
        }
      }

      if (p.education?.length) {
        for (const edu of p.education) {
          const { data: inserted } = await supabase.from('education_history').insert({
            user_id: user.id, degree: edu.degree || 'Degree', institution: edu.institution || 'Institution',
            field_of_study: edu.field_of_study || null, start_date: edu.start_date || null, end_date: edu.end_date || null,
          }).select().single();
          if (inserted) setEducation(prev => [inserted, ...prev]);
        }
      }

      if (p.certifications?.length) {
        for (const cert of p.certifications) {
          const { data: inserted } = await supabase.from('certifications').insert({
            user_id: user.id, name: cert.name || 'Certification', issuing_organization: cert.issuing_organization || 'Unknown', issue_date: cert.issue_date || null,
          }).select().single();
          if (inserted) setCertifications(prev => [inserted, ...prev]);
        }
      }

      toast({ title: 'LinkedIn profile imported!', description: 'Review the populated fields and click Save Profile.' });
      setLinkedinDialogOpen(false);
      setLinkedinText('');
      setLinkedinUrl('');
    } catch (err: any) {
      console.error('LinkedIn import error:', err);
      const message = await getSupabaseFunctionErrorMessage(
        err,
        'LinkedIn import failed. Try a public LinkedIn profile URL or paste the profile text from LinkedIn.',
      );
      toast({ title: 'LinkedIn import failed', description: message, variant: 'destructive' });
    } finally {
      setImportingLinkedin(false);
    }
  };

  const openCvPicker = async () => {
    if (!user) return;
    setLoadingCvs(true);
    setCvPickerOpen(true);
    const { data } = await supabase.from('master_documents').select('*').eq('user_id', user.id).eq('document_type', 'cv').order('created_at', { ascending: false });
    setCvDocuments(data ?? []);
    setLoadingCvs(false);
  };

  const extractFromCv = async (documentId: string) => {
    if (!user) return;
    setExtracting(true);
    setCvPickerOpen(false);
    toast({ title: 'Extracting profile from CV...', description: 'AI is parsing your document. This may take a moment.' });

    try {
      const { data, error } = await supabase.functions.invoke('parse-cv', { body: { document_id: documentId } });
      if (error) throw error;
      if (!data?.parsed) throw new Error('No parsed data returned');

      const p = data.parsed;

      // Update profile fields
      setProfile(prev => ({
        ...prev,
        full_name: p.full_name || prev.full_name,
        headline: p.headline || prev.headline,
        summary: p.summary || prev.summary,
        email: p.email || prev.email,
        phone: p.phone || prev.phone,
        location: p.location || prev.location,
        country: p.country || prev.country,
        desired_titles: p.desired_titles?.length ? p.desired_titles : prev.desired_titles,
      }));

      // Insert skills
      if (p.skills?.length) {
        const existingNames = new Set(skills.map((s: any) => s.skill_name.toLowerCase()));
        const newSkills = p.skills.filter((s: string) => !existingNames.has(s.toLowerCase()));
        if (newSkills.length) {
          const { data: insertedSkills } = await supabase.from('profile_skills')
            .insert(newSkills.map((s: string) => ({ user_id: user.id, skill_name: s })))
            .select();
          if (insertedSkills) setSkills(prev => [...prev, ...insertedSkills]);
        }
      }

      // Insert employment
      if (p.employment?.length) {
        for (const emp of p.employment) {
          const { data: inserted } = await supabase.from('employment_history').insert({
            user_id: user.id, title: emp.title || 'Untitled', company: emp.company || 'Unknown',
            location: emp.location || null, start_date: emp.start_date || '2020-01-01',
            end_date: emp.end_date || null, is_current: emp.is_current || false,
            description: emp.description || null, achievements: emp.achievements || null,
          }).select().single();
          if (inserted) setEmployment(prev => [inserted, ...prev]);
        }
      }

      // Insert education
      if (p.education?.length) {
        for (const edu of p.education) {
          const { data: inserted } = await supabase.from('education_history').insert({
            user_id: user.id, degree: edu.degree || 'Degree', institution: edu.institution || 'Institution',
            field_of_study: edu.field_of_study || null,
            start_date: edu.start_date || null, end_date: edu.end_date || null,
          }).select().single();
          if (inserted) setEducation(prev => [inserted, ...prev]);
        }
      }

      // Insert certifications
      if (p.certifications?.length) {
        for (const cert of p.certifications) {
          const { data: inserted } = await supabase.from('certifications').insert({
            user_id: user.id, name: cert.name || 'Certification',
            issuing_organization: cert.issuing_organization || 'Unknown',
            issue_date: cert.issue_date || null,
          }).select().single();
          if (inserted) setCertifications(prev => [inserted, ...prev]);
        }
      }

      toast({ title: 'Profile extracted!', description: 'Review the populated fields and click Save Profile to persist changes.' });
    } catch (err: any) {
      console.error('CV extraction error:', err);
      const message = await getSupabaseFunctionErrorMessage(
        err,
        'Could not extract profile from CV. Try a PDF or DOCX with selectable text.',
      );
      toast({ title: 'Extraction failed', description: message, variant: 'destructive' });
    } finally {
      setExtracting(false);
    }
  };

  useEffect(() => {
    if (!user) return;
    const load = async () => {
      const [profileRes, skillsRes, empRes, eduRes, certRes, proofRes, photoRes] = await Promise.all([
        supabase.from('profiles_v2').select('*').eq('user_id', user.id).maybeSingle(),
        supabase.from('profile_skills').select('*').eq('user_id', user.id).order('is_primary', { ascending: false }),
        supabase.from('employment_history').select('*').eq('user_id', user.id).order('start_date', { ascending: false }),
        supabase.from('education_history').select('*').eq('user_id', user.id).order('start_date', { ascending: false }),
        supabase.from('certifications').select('*').eq('user_id', user.id).order('issue_date', { ascending: false }),
        supabase.from('proof_points').select('*').eq('user_id', user.id).order('created_at', { ascending: false }),
        supabase.from('user_preferences').select('value').eq('user_id', user.id).eq('key', 'profile_photo_url').maybeSingle(),
      ]);
      const metadata = (user.user_metadata || {}) as Record<string, unknown>;
      const photoUrl = photoRes.data?.value || String(metadata.avatar_url || metadata.picture || '');
      if (profileRes.data) {
        const p = profileRes.data as any;
        setProfile({ ...p, photo_url: photoUrl, desired_titles: Array.isArray(p.desired_titles) ? p.desired_titles : [] });
      } else if (photoUrl) {
        setProfile(prev => ({ ...prev, photo_url: photoUrl }));
      }
      setSkills(skillsRes.data ?? []);
      setEmployment(empRes.data ?? []);
      setEducation(eduRes.data ?? []);
      setCertifications(certRes.data ?? []);
      setProofPoints(proofRes.data ?? []);
      setLoading(false);
    };
    load();
  }, [user]);

  const saveProfile = async () => {
    if (!user) return;
    setSaving(true);
    const profileFields: any = { ...profile };
    delete profileFields.photo_url;
    const [{ error }, candidateResult] = await Promise.all([
      supabase.from('profiles_v2').upsert({ user_id: user.id, ...profileFields }, { onConflict: 'user_id' }),
      syncCandidateProfile(user.id, profile, skills, proofPoints),
    ]);
    if (error || candidateResult.error) {
      const message = error?.message || candidateResult.error?.message || 'Unknown error';
      toast({ title: 'Error saving profile', description: message, variant: 'destructive' });
    } else {
      toast({ title: 'Profile saved', description: 'Your profile changes were saved.' });
    }
    setSaving(false);
  };

  const addSkill = async () => {
    if (!user || !newSkill.trim()) return;
    const { data, error } = await supabase.from('profile_skills').insert({ user_id: user.id, skill_name: newSkill.trim() }).select().single();
    if (data) { setSkills([...skills, data]); setNewSkill(''); }
    if (error) toast({ title: 'Error', description: error.message, variant: 'destructive' });
  };

  const removeSkill = async (id: string) => {
    await supabase.from('profile_skills').delete().eq('id', id);
    setSkills(skills.filter(s => s.id !== id));
  };

  const deleteItem = async (table: 'employment_history' | 'education_history' | 'certifications' | 'proof_points', id: string, setter: Function, list: any[]) => {
    await supabase.from(table).delete().eq('id', id);
    setter(list.filter((i: any) => i.id !== id));
    toast({ title: 'Deleted' });
  };

  const updateField = (field: keyof ProfileData, value: string | number) => setProfile(prev => ({ ...prev, [field]: value }));

  if (loading) return <div className="animate-fade-in p-8 text-center text-muted-foreground">Loading profile...</div>;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Profile"
        description="Your canonical professional profile — the source of truth for all tailored documents"
        actions={
          <div className="flex gap-2 flex-wrap">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" className="text-destructive border-destructive/30 hover:bg-destructive/10" disabled={clearing}>
                  {clearing ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <RotateCcw className="w-4 h-4 mr-2" />}
                  {clearing ? 'Clearing...' : 'Clear Profile'}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Clear entire profile?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This will permanently delete all your profile data including skills, employment history, education, certifications, and proof points. This action cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={clearProfile} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                    Yes, clear everything
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <Button variant="outline" onClick={() => setLinkedinDialogOpen(true)} disabled={importingLinkedin}>
              {importingLinkedin ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Linkedin className="w-4 h-4 mr-2" />}
              {importingLinkedin ? 'Importing...' : 'Import LinkedIn'}
            </Button>
            <Button variant="outline" onClick={openCvPicker} disabled={extracting}>
              {extracting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Sparkles className="w-4 h-4 mr-2" />}
              {extracting ? 'Extracting...' : 'Extract from CV'}
            </Button>
            <Button onClick={saveProfile} disabled={saving}>
              <Save className="w-4 h-4 mr-2" />{saving ? 'Saving...' : 'Save Profile'}
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Strength Meter Sidebar */}
        <div className="lg:col-span-1 space-y-4">
          <ProfileStrengthMeter
            profile={profile}
            skills={skills}
            employment={employment}
            education={education}
            certifications={certifications}
            proofPoints={proofPoints}
          />
        </div>

        {/* Main Content */}
        <div className="lg:col-span-3">
      <Tabs defaultValue="personal" className="space-y-4">
        <div className="overflow-x-auto -mx-4 px-4 lg:mx-0 lg:px-0">
          <TabsList className="w-max">
            <TabsTrigger value="personal">Personal</TabsTrigger>
            <TabsTrigger value="skills">Skills</TabsTrigger>
            <TabsTrigger value="experience">Experience ({employment.length})</TabsTrigger>
            <TabsTrigger value="education">Education ({education.length})</TabsTrigger>
            <TabsTrigger value="certifications">Certs ({certifications.length})</TabsTrigger>
            <TabsTrigger value="proofpoints">Proof ({proofPoints.length})</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="personal" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Basic Information</CardTitle></CardHeader>
            <CardContent className="space-y-6">
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                <div className="h-24 w-24 shrink-0 rounded-full overflow-hidden border-2 border-border bg-muted flex items-center justify-center">
                  {profile.photo_url ? (
                    <img src={profile.photo_url} alt="Profile" className="h-full w-full object-cover" />
                  ) : (
                    <Camera className="h-8 w-8 text-muted-foreground" />
                  )}
                </div>
                <div>
                  <p className="font-medium">Profile photo</p>
                  <p className="text-xs text-muted-foreground mb-2">Included on tailored CVs. JPEG or PNG, up to 5 MB.</p>
                  <input ref={photoInputRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoSelected} />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => photoInputRef.current?.click()} disabled={uploadingPhoto}>
                      {uploadingPhoto ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Camera className="w-4 h-4 mr-2" />}
                      {profile.photo_url ? 'Change photo' : 'Upload photo'}
                    </Button>
                    {profile.photo_url && (
                      <Button size="sm" variant="ghost" className="text-destructive" onClick={removePhoto} disabled={uploadingPhoto}>
                        <Trash2 className="w-4 h-4 mr-2" />Remove
                      </Button>
                    )}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2"><Label>Full Name</Label><Input value={profile.full_name} onChange={e => updateField('full_name', e.target.value)} /></div>
                <div className="space-y-2"><Label>Headline</Label><Input value={profile.headline} onChange={e => updateField('headline', e.target.value)} placeholder="e.g. Senior Software Engineer" /></div>
                <div className="space-y-2 md:col-span-2"><Label>Professional Summary</Label><Textarea value={profile.summary} onChange={e => updateField('summary', e.target.value)} rows={4} /></div>
                <div className="space-y-2"><Label>Email</Label><Input value={profile.email} onChange={e => updateField('email', e.target.value)} type="email" /></div>
                <div className="space-y-2"><Label>Phone</Label><Input value={profile.phone} onChange={e => updateField('phone', e.target.value)} /></div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="text-base">Location & Preferences</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Location</Label><Input value={profile.location} onChange={e => updateField('location', e.target.value)} /></div>
              <div className="space-y-2"><Label>Country</Label><Input value={profile.country} onChange={e => updateField('country', e.target.value)} /></div>
              <div className="space-y-2"><Label>Visa Status</Label><Input value={profile.visa_status} onChange={e => updateField('visa_status', e.target.value)} /></div>
              <div className="space-y-2"><Label>Work Authorization</Label><Input value={profile.work_authorization} onChange={e => updateField('work_authorization', e.target.value)} /></div>
              <div className="space-y-2"><Label>Desired Seniority</Label><Input value={profile.desired_seniority} onChange={e => updateField('desired_seniority', e.target.value)} /></div>
              <div className="space-y-2">
                <Label>Remote Preference</Label>
                <select className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={profile.remote_preference} onChange={e => updateField('remote_preference', e.target.value)}>
                  <option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">On-site</option><option value="flexible">Flexible</option>
                </select>
              </div>
              <div className="space-y-2"><Label>Min Salary</Label><Input type="number" value={profile.desired_salary_min} onChange={e => updateField('desired_salary_min', Number(e.target.value))} /></div>
              <div className="space-y-2"><Label>Max Salary</Label><Input type="number" value={profile.desired_salary_max} onChange={e => updateField('desired_salary_max', Number(e.target.value))} /></div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="text-base">Desired Job Titles</CardTitle></CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground mb-3">These titles power the automated hourly job search. Add the roles you're targeting.</p>
              <div className="flex gap-2 mb-4">
                <Input
                  value={newDesiredTitle}
                  onChange={e => setNewDesiredTitle(e.target.value)}
                  placeholder="e.g. Senior Software Engineer"
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newDesiredTitle.trim()) {
                      setProfile(prev => ({ ...prev, desired_titles: [...prev.desired_titles, newDesiredTitle.trim()] }));
                      setNewDesiredTitle('');
                    }
                  }}
                />
                <Button size="sm" onClick={() => {
                  if (newDesiredTitle.trim()) {
                    setProfile(prev => ({ ...prev, desired_titles: [...prev.desired_titles, newDesiredTitle.trim()] }));
                    setNewDesiredTitle('');
                  }
                }}><Plus className="w-4 h-4" /></Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {profile.desired_titles.map((title, i) => (
                  <Badge key={i} variant="secondary" className="gap-1 pr-1">
                    {title}
                    <button onClick={() => setProfile(prev => ({ ...prev, desired_titles: prev.desired_titles.filter((_, idx) => idx !== i) }))} className="ml-1 hover:text-destructive"><X className="w-3 h-3" /></button>
                  </Badge>
                ))}
                {profile.desired_titles.length === 0 && <p className="text-sm text-muted-foreground">No desired titles set. The auto-search won't run without them.</p>}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="text-base">Links</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-1 gap-4">
              <div className="space-y-2"><Label>LinkedIn</Label><Input value={profile.linkedin_url} onChange={e => updateField('linkedin_url', e.target.value)} /></div>
              <div className="space-y-2"><Label>GitHub</Label><Input value={profile.github_url} onChange={e => updateField('github_url', e.target.value)} /></div>
              <div className="space-y-2"><Label>Portfolio</Label><Input value={profile.portfolio_url} onChange={e => updateField('portfolio_url', e.target.value)} /></div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="skills">
          <Card>
            <CardHeader><CardTitle className="text-base">Skills</CardTitle></CardHeader>
            <CardContent>
              <div className="flex gap-2 mb-4">
                <Input value={newSkill} onChange={e => setNewSkill(e.target.value)} placeholder="Add a skill..." onKeyDown={e => e.key === 'Enter' && addSkill()} />
                <Button onClick={addSkill} size="sm"><Plus className="w-4 h-4" /></Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {skills.map(skill => (
                  <Badge key={skill.id} variant="secondary" className="gap-1 pr-1">
                    {skill.skill_name}
                    <button onClick={() => removeSkill(skill.id)} className="ml-1 hover:text-destructive"><X className="w-3 h-3" /></button>
                  </Badge>
                ))}
                {skills.length === 0 && <p className="text-sm text-muted-foreground">No skills added yet.</p>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="experience">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Employment History</CardTitle>
              <Button size="sm" onClick={() => setEmpModal({ open: true })}><Plus className="w-4 h-4 mr-1" />Add</Button>
            </CardHeader>
            <CardContent>
              {employment.length === 0 ? (
                <EmptyState icon={Briefcase} title="No experience added" description="Add your work history to improve job matching." actionLabel="Add Experience" onAction={() => setEmpModal({ open: true })} />
              ) : (
                <div className="space-y-3">
                  {employment.map(emp => (
                    <div key={emp.id} className="border border-border rounded-lg p-4 group">
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-semibold text-foreground">{emp.title}</h3>
                          <p className="text-sm text-muted-foreground">{emp.company}{emp.location ? ` • ${emp.location}` : ''}</p>
                          <p className="text-xs text-muted-foreground mt-1">{emp.start_date} — {emp.is_current ? 'Present' : emp.end_date || 'N/A'}</p>
                          {emp.description && <p className="text-sm text-foreground mt-2">{emp.description}</p>}
                        </div>
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Button variant="ghost" size="sm" onClick={() => setEmpModal({ open: true, item: emp })}><Pencil className="w-3 h-3" /></Button>
                          <Button variant="ghost" size="sm" className="text-destructive" onClick={() => deleteItem('employment_history', emp.id, setEmployment, employment)}><Trash2 className="w-3 h-3" /></Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="education">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Education</CardTitle>
              <Button size="sm" onClick={() => setEduModal({ open: true })}><Plus className="w-4 h-4 mr-1" />Add</Button>
            </CardHeader>
            <CardContent>
              {education.length === 0 ? (
                <EmptyState icon={GraduationCap} title="No education added" description="Add your educational background." actionLabel="Add Education" onAction={() => setEduModal({ open: true })} />
              ) : (
                <div className="space-y-3">
                  {education.map(edu => (
                    <div key={edu.id} className="border border-border rounded-lg p-4 group">
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-semibold text-foreground">{edu.degree}</h3>
                          <p className="text-sm text-muted-foreground">{edu.institution}{edu.field_of_study ? ` — ${edu.field_of_study}` : ''}</p>
                          {(edu.start_date || edu.end_date) && <p className="text-xs text-muted-foreground mt-1">{edu.start_date || '?'} — {edu.end_date || '?'}</p>}
                        </div>
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Button variant="ghost" size="sm" onClick={() => setEduModal({ open: true, item: edu })}><Pencil className="w-3 h-3" /></Button>
                          <Button variant="ghost" size="sm" className="text-destructive" onClick={() => deleteItem('education_history', edu.id, setEducation, education)}><Trash2 className="w-3 h-3" /></Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="certifications">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Certifications</CardTitle>
              <Button size="sm" onClick={() => setCertModal({ open: true })}><Plus className="w-4 h-4 mr-1" />Add</Button>
            </CardHeader>
            <CardContent>
              {certifications.length === 0 ? (
                <EmptyState icon={Award} title="No certifications" description="Add your professional certifications." actionLabel="Add Certification" onAction={() => setCertModal({ open: true })} />
              ) : (
                <div className="space-y-3">
                  {certifications.map(cert => (
                    <div key={cert.id} className="border border-border rounded-lg p-4 group">
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-semibold text-foreground">{cert.name}</h3>
                          <p className="text-sm text-muted-foreground">{cert.issuing_organization}</p>
                          {cert.issue_date && <p className="text-xs text-muted-foreground mt-1">Issued: {cert.issue_date}{cert.expiry_date ? ` • Expires: ${cert.expiry_date}` : ''}</p>}
                        </div>
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Button variant="ghost" size="sm" onClick={() => setCertModal({ open: true, item: cert })}><Pencil className="w-3 h-3" /></Button>
                          <Button variant="ghost" size="sm" className="text-destructive" onClick={() => deleteItem('certifications', cert.id, setCertifications, certifications)}><Trash2 className="w-3 h-3" /></Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="proofpoints">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Proof Points</CardTitle>
              <Button size="sm" onClick={() => setProofModal({ open: true })}><Plus className="w-4 h-4 mr-1" />Add</Button>
            </CardHeader>
            <CardContent>
              {proofPoints.length === 0 ? (
                <EmptyState icon={Zap} title="No proof points" description="Add quantified achievements that can be reused across tailored documents." actionLabel="Add Proof Point" onAction={() => setProofModal({ open: true })} />
              ) : (
                <div className="space-y-3">
                  {proofPoints.map(pp => (
                    <div key={pp.id} className="border border-border rounded-lg p-4 group">
                      <div className="flex items-start justify-between">
                        <div>
                          <div className="flex items-center gap-2 mb-1">
                            <Badge variant="outline" className="text-xs capitalize">{pp.category}</Badge>
                            {pp.metric_value && <Badge variant="secondary" className="text-xs">{pp.metric_value}</Badge>}
                          </div>
                          <p className="text-sm text-foreground">{pp.statement}</p>
                          {pp.context && <p className="text-xs text-muted-foreground mt-1">{pp.context}</p>}
                        </div>
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Button variant="ghost" size="sm" onClick={() => setProofModal({ open: true, item: pp })}><Pencil className="w-3 h-3" /></Button>
                          <Button variant="ghost" size="sm" className="text-destructive" onClick={() => deleteItem('proof_points', pp.id, setProofPoints, proofPoints)}><Trash2 className="w-3 h-3" /></Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
        </div>
      </div>

      {/* Modals */}
      {empModal.open && user && (
        <EmploymentModal
          open={empModal.open}
          onClose={() => setEmpModal({ open: false })}
          userId={user.id}
          editItem={empModal.item}
          onSaved={(item) => {
            if (empModal.item) {
              setEmployment(employment.map(e => e.id === item.id ? item : e));
            } else {
              setEmployment([item, ...employment]);
            }
          }}
        />
      )}
      {eduModal.open && user && (
        <EducationModal
          open={eduModal.open}
          onClose={() => setEduModal({ open: false })}
          userId={user.id}
          editItem={eduModal.item}
          onSaved={(item) => {
            if (eduModal.item) {
              setEducation(education.map(e => e.id === item.id ? item : e));
            } else {
              setEducation([item, ...education]);
            }
          }}
        />
      )}
      {certModal.open && user && (
        <CertificationModal
          open={certModal.open}
          onClose={() => setCertModal({ open: false })}
          userId={user.id}
          editItem={certModal.item}
          onSaved={(item) => {
            if (certModal.item) {
              setCertifications(certifications.map(c => c.id === item.id ? item : c));
            } else {
              setCertifications([item, ...certifications]);
            }
          }}
        />
      )}
      {proofModal.open && user && (
        <ProofPointModal
          open={proofModal.open}
          onClose={() => setProofModal({ open: false })}
          userId={user.id}
          employmentOptions={employment.map(e => ({ id: e.id, title: e.title, company: e.company }))}
          editItem={proofModal.item}
          onSaved={(item) => {
            if (proofModal.item) {
              setProofPoints(proofPoints.map(p => p.id === item.id ? item : p));
            } else {
              setProofPoints([item, ...proofPoints]);
            }
          }}
        />
      )}

      {/* CV Picker Dialog */}
      <Dialog open={cvPickerOpen} onOpenChange={setCvPickerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Extract Profile from CV</DialogTitle>
            <DialogDescription>
              Select an uploaded CV to auto-fill your profile fields, skills, experience, education, and certifications using AI.
            </DialogDescription>
          </DialogHeader>
          {loadingCvs ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : cvDocuments.length === 0 ? (
            <div className="text-center py-8">
              <FileText className="w-10 h-10 mx-auto text-muted-foreground mb-2" />
              <p className="text-sm text-muted-foreground">No CVs uploaded yet. Go to the CV Library to upload one first.</p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[300px] overflow-y-auto">
              {cvDocuments.map(doc => (
                <button
                  key={doc.id}
                  onClick={() => extractFromCv(doc.id)}
                  className="w-full flex items-center gap-3 p-3 rounded-lg border border-border hover:bg-accent/50 transition-colors text-left"
                >
                  <FileText className="w-5 h-5 text-primary shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-sm text-foreground truncate">{doc.title}</p>
                    <p className="text-xs text-muted-foreground">{doc.file_name} • {new Date(doc.created_at).toLocaleDateString()}</p>
                  </div>
                  {doc.is_primary && <Badge variant="secondary" className="text-xs shrink-0">Primary</Badge>}
                </button>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* LinkedIn Import Dialog */}
      <Dialog open={linkedinDialogOpen} onOpenChange={setLinkedinDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Import from LinkedIn</DialogTitle>
            <DialogDescription>
              Paste your LinkedIn profile content or provide your LinkedIn profile URL to auto-fill your profile.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>LinkedIn Profile URL</Label>
              <Input
                value={linkedinUrl}
                onChange={e => setLinkedinUrl(e.target.value)}
                placeholder="https://linkedin.com/in/yourname"
              />
              <p className="text-xs text-muted-foreground">We will try to fetch and scrape the profile from this URL. If the profile is private or unavailable, you can paste the profile text below as a fallback.</p>
            </div>
            <div className="space-y-2">
              <Label>Pasted LinkedIn Profile Text (fallback)</Label>
              <Textarea
                value={linkedinText}
                onChange={e => setLinkedinText(e.target.value)}
                placeholder="Open your LinkedIn profile → Select All (Ctrl+A) → Copy (Ctrl+C) → Paste here (Ctrl+V)"
                rows={8}
                className="text-xs"
              />
              <p className="text-xs text-muted-foreground">{linkedinText.length > 0 ? `${linkedinText.length} characters pasted` : 'Paste your LinkedIn profile text here if URL scraping is unavailable'}</p>
            </div>
            <Button onClick={importFromLinkedin} className="w-full" disabled={(!(linkedinText.trim() || linkedinUrl.trim()) || importingLinkedin)}>
              {importingLinkedin ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Importing...</> : <><Linkedin className="w-4 h-4 mr-2" />Import Profile</>}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Profile;
