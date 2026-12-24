/** A forecast whose today has no values starts at tomorrow: the card asked about tomorrow shows tomorrow, not now. */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { WeatherCard } from '@shared/cards';
import { WeatherCardView } from '@renderer/assistant/cards/WeatherCardView';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';

const TOMORROW: WeatherCard = {
  kind: 'weather',
  id: 'w1',
  createdAt: 1,
  place: 'Paris, France',
  units: 'metric',
  current: {
    temp: 19,
    feelsLike: 18,
    condition: 'clear',
    summary: 'Clear',
    isDay: true,
    humidity: 40,
    windSpeed: 5,
    windUnit: 'km/h',
  },
  days: [
    {
      date: '2026-06-16',
      label: 'Tomorrow',
      condition: 'rain',
      summary: 'Light rain',
      tempMax: 17,
      tempMin: 11,
      precipChance: 70,
    },
  ],
  focusDay: 0,
};

describe('WeatherCardView', () => {
  it('shows the asked day though it is the first of the list', () => {
    render(
      <ControllerContext.Provider value={{} as AssistantController}>
        <WeatherCardView card={TOMORROW} index={0} />
      </ControllerContext.Provider>,
    );
    expect(screen.getByText(/70% chance of rain/)).toBeInTheDocument();
  });
});
