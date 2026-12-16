import type { ImagePickerAsset } from 'expo-image-picker';

/** Native callers use Expo ImagePicker. Metro selects browserPickedFile.web.ts for DOM file inputs. */
export async function browserPickedFile(_file: File): Promise<ImagePickerAsset> {
  throw new Error('The browser file picker requires a web browser.');
}
