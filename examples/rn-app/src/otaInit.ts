// Imported first by index.js so the crash handler is in place before App's module code runs.
import { installCrashHandler } from '@ota/react-native';

installCrashHandler();
