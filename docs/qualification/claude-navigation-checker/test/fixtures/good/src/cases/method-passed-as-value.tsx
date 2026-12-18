import { router } from 'expo-router';
interface Deps { navigate: (href: string) => void }
function finish(deps: Deps) { deps.navigate('/events'); }
export const methodPassedAsValue = () => finish({ navigate: router.replace });
