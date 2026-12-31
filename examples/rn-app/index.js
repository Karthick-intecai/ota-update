/**
 * @format
 */

// Crash reporting first, so errors in everything after it are caught.
import '@ota/observability';
import './src/otaInit';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
