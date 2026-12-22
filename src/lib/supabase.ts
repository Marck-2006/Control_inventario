import { createClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://degimqbmsudgrvxvcadl.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_-genSq3KP5Otcr1tE5__AA_ODiOAK0Z';

const supabaseUrl =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ||
  DEFAULT_SUPABASE_URL;

const supabasePublishableKey =
  (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() ||
  DEFAULT_SUPABASE_PUBLISHABLE_KEY;

export const PRODUCT_IMAGES_BUCKET = 'product-images';

export const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  realtime: {
    params: {
      eventsPerSecond: 10,
    },
  },
});
