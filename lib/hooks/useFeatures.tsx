'use client';

import { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { FEATURES, Feature, isFeatureAvailable } from '@/lib/features';
import { api, apiAll, messageOf } from '@/lib/api-client';

interface EnabledFeatures {
  [key: string]: boolean;
}

interface FeatureContextType {
  // Check if a feature is enabled
  isEnabled: (featureKey: string) => boolean;
  
  // Get feature info
  getFeature: (featureKey: string) => Feature | undefined;
  
  // Get all enabled features
  enabledFeatures: EnabledFeatures;
  
  // Enable/disable features (requires API call)
  enableFeature: (featureKey: string) => Promise<{ success: boolean; error?: string }>;
  disableFeature: (featureKey: string) => Promise<{ success: boolean; error?: string }>;
  
  // Loading state
  isLoading: boolean;
  
  // Refresh features from server
  refresh: () => Promise<void>;
}

const FeatureContext = createContext<FeatureContextType | null>(null);

interface FeatureProviderProps {
  children: ReactNode;
  initialFeatures?: EnabledFeatures;
}

export function FeatureProvider({ children, initialFeatures }: FeatureProviderProps) {
  const [enabledFeatures, setEnabledFeatures] = useState<EnabledFeatures>(
    initialFeatures || getDefaultFeatures()
  );
  const [isLoading, setIsLoading] = useState(!initialFeatures);

  // Get default features based on FEATURES registry
  function getDefaultFeatures(): EnabledFeatures {
    const defaults: EnabledFeatures = {};
    Object.values(FEATURES).forEach(feature => {
      defaults[feature.key] = feature.defaultEnabled && isFeatureAvailable(feature.key);
    });
    return defaults;
  }

  // Fetch features from server
  const fetchFeatures = useCallback(async () => {
    try {
      const rows = await apiAll<{ feature_key: string; is_enabled: boolean }>('/api/v1/features');
      const features: EnabledFeatures = {};
      rows.forEach(f => {
        features[f.feature_key] = f.is_enabled;
      });
      setEnabledFeatures(features);
    } catch (error) {
      console.error('Failed to fetch features:', error);
      // Fall back to defaults
      setEnabledFeatures(getDefaultFeatures());
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Initial fetch
  useEffect(() => {
    if (!initialFeatures) {
      fetchFeatures();
    }
  }, [initialFeatures, fetchFeatures]);

  // Check if feature is enabled
  const isEnabled = useCallback((featureKey: string): boolean => {
    // First check if feature exists and is available
    const feature = FEATURES[featureKey];
    if (!feature) return false;
    if (!isFeatureAvailable(featureKey)) return false;
    
    // Check enabled state
    return enabledFeatures[featureKey] ?? feature.defaultEnabled;
  }, [enabledFeatures]);

  // Get feature info
  const getFeature = useCallback((featureKey: string): Feature | undefined => {
    return FEATURES[featureKey];
  }, []);

  // Turn a feature on or off (PATCH /api/v1/features/{key}). A preview or
  // experimental feature is acknowledged in the settings page first.
  const setFeature = useCallback(async (featureKey: string, enabled: boolean): Promise<{ success: boolean; error?: string }> => {
    try {
      await api(`/api/v1/features/${encodeURIComponent(featureKey)}`, { method: 'PATCH', json: { is_enabled: enabled } });
      setEnabledFeatures(prev => ({ ...prev, [featureKey]: enabled }));
      return { success: true };
    } catch (error) {
      return { success: false, error: messageOf(error, enabled ? 'Failed to enable feature' : 'Failed to disable feature') };
    }
  }, []);

  const enableFeature = useCallback((featureKey: string) => setFeature(featureKey, true), [setFeature]);
  const disableFeature = useCallback((featureKey: string) => setFeature(featureKey, false), [setFeature]);

  const value: FeatureContextType = {
    isEnabled,
    getFeature,
    enabledFeatures,
    enableFeature,
    disableFeature,
    isLoading,
    refresh: fetchFeatures,
  };

  return (
    <FeatureContext.Provider value={value}>
      {children}
    </FeatureContext.Provider>
  );
}

// Hook to use features
export function useFeatures() {
  const context = useContext(FeatureContext);
  if (!context) {
    throw new Error('useFeatures must be used within a FeatureProvider');
  }
  return context;
}

// Simple hook to check if a single feature is enabled
export function useFeature(featureKey: string): { isEnabled: boolean; feature: Feature | undefined; isLoading: boolean } {
  const { isEnabled, getFeature, isLoading } = useFeatures();
  return {
    isEnabled: isEnabled(featureKey),
    feature: getFeature(featureKey),
    isLoading,
  };
}

// HOC to conditionally render based on feature flag
export function withFeature<P extends object>(
  WrappedComponent: React.ComponentType<P>,
  featureKey: string,
  FallbackComponent?: React.ComponentType<P>
) {
  return function FeatureGatedComponent(props: P) {
    const { isEnabled, isLoading } = useFeature(featureKey);
    
    if (isLoading) {
      return null; // Or a loading spinner
    }
    
    if (!isEnabled) {
      return FallbackComponent ? <FallbackComponent {...props} /> : null;
    }
    
    return <WrappedComponent {...props} />;
  };
}
