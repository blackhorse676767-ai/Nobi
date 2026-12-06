export type AppSection =
  | 'dashboard'
  | 'compose'
  | 'scheduler'
  | 'analytics'
  | 'history'
  | 'settings';

export interface RecipientInput {
  email: string;
  name: string;
}

export interface AttachmentItem {
  id: string;
  campaign_id?: string | null;
  original_name: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  created_at?: string;
}

export interface CampaignStats {
  total?: number;
  sentOk: number;
  failed: number;
  bounced: number;
  unsubscribed?: number;
  opened: number;
  totalOpens?: number;
  clicked: number;
  totalClicks?: number;
}

export interface Campaign {
  id: string;
  owner_uid: string;
  owner_email: string;
  name: string;
  sender_name: string;
  reply_to_email: string;
  subject: string;
  body_html: string;
  signature_html: string;
  track_opens: number;
  track_clicks: number;
  include_unsubscribe: number;
  status: 'draft' | 'scheduled' | 'sending' | 'paused' | 'completed' | 'cancelled' | 'failed';
  scheduled_at: string | null;
  timezone: string;
  followup_enabled: number;
  followup_delay_days: number;
  followup_subject: string;
  followup_body_html: string;
  followup_status: string;
  followup_scheduled_at: string | null;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  attachmentCount?: number;
  stats?: CampaignStats;
}

export interface RecipientRecord {
  id: string;
  campaign_id: string;
  email: string;
  name: string;
  tracking_id: string;
  status: 'pending' | 'sent' | 'bounced' | 'failed' | 'unsubscribed';
  gmail_message_id: string | null;
  gmail_thread_id: string | null;
  error_message: string | null;
  sent_at: string | null;
  open_count: number;
  first_opened_at: string | null;
  last_opened_at: string | null;
  click_count: number;
  last_clicked_at: string | null;
  followup_sent: number;
  followup_sent_at: string | null;
  followup_error: string | null;
}

export interface TrackingEventRecord {
  id: string;
  campaign_id: string;
  recipient_id: string;
  tracking_id: string;
  event_type: 'open' | 'click' | 'bounce' | 'unsubscribe' | 'sent' | 'failed' | 'followup_sent';
  target_url: string | null;
  user_agent: string | null;
  created_at: string;
  recipient_email?: string;
  recipient_name?: string;
}

export interface DashboardMetrics {
  totalCampaigns: number;
  totalRecipients: number;
  totalEmailsSent: number;
  acceptedByGmail: number;
  openedEmails: number;
  totalOpens: number;
  clickedLinks: number;
  uniqueClicked: number;
  failedEmails: number;
  bouncedEmails: number;
  bounceRate: number;
  scheduledCampaigns: number;
  unsubscribedCount: number;
}

export interface TimelinePoint {
  day: string;
  sent: number;
  opens: number;
  clicks: number;
  bounces: number;
}

export interface UserSettings {
  owner_uid: string;
  owner_email: string;
  default_sender_name: string;
  default_signature: string;
  tracking_opens_enabled: number;
  tracking_clicks_enabled: number;
  include_unsubscribe_link: number;
  timezone: string;
  tracking_base_url?: string;
  updated_at: string;
}

export interface UnsubscribeEntry {
  id: string;
  email: string;
  campaign_id: string | null;
  reason: string | null;
  created_at: string;
}
