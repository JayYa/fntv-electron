import { installSwipeNavigation } from '../core/swipeNavigation';

if (window.location.protocol !== 'file:') {
    installSwipeNavigation();
}

export {};
