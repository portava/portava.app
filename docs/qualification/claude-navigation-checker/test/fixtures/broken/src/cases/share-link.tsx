import { canonicalUrl } from '../constants/canonicalUrl';
export const shareLink = (post: { id: string }) => canonicalUrl(`/posts/${post.id}`);
export const appLink = () => 'travelbuddy://auth/callback';
