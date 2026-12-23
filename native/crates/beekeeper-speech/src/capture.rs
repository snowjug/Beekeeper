//! The microphone: the default input device, mixed down to one channel and cut into chunks of 100 ms.

use std::fmt;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{ErrorKind, FromSample, SampleFormat, SizedSample, Stream, StreamConfig};

#[derive(Debug)]
pub struct CaptureError(String);

impl fmt::Display for CaptureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "The microphone could not be opened: {}", self.0)
    }
}

impl std::error::Error for CaptureError {}

fn failed(error: impl fmt::Display) -> CaptureError {
    CaptureError(error.to_string())
}

/// Mixes interleaved frames down to one channel and hands them on 100 ms at a time.
pub struct Chunker {
    channels: usize,
    size: usize,
    buffer: Vec<f32>,
}

impl Chunker {
    pub fn new(rate: u32, channels: u16) -> Self {
        let size = (rate / 10).max(1) as usize;
        Chunker {
            channels: usize::from(channels.max(1)),
            size,
            buffer: Vec::with_capacity(size),
        }
    }

    pub fn push<T: Copy>(&mut self, data: &[T], sink: &mut impl FnMut(Vec<f32>))
    where
        f32: FromSample<T>,
    {
        for frame in data.chunks_exact(self.channels) {
            let sum: f32 = frame.iter().map(|&s| f32::from_sample_(s)).sum();
            self.buffer.push(sum / self.channels as f32);
            if self.buffer.len() == self.size {
                sink(std::mem::replace(
                    &mut self.buffer,
                    Vec::with_capacity(self.size),
                ));
            }
        }
    }
}

/// The open microphone; dropping it lets go of it.
pub struct Microphone {
    _stream: Stream,
    rate: u32,
}

impl Microphone {
    /// Opens the default input device. `sink` is given each chunk on the audio thread, so it should only hand it on;
    /// `lost` is told when the device goes away or the stream fails.
    pub fn open(
        sink: impl FnMut(Vec<f32>) + Send + 'static,
        lost: impl FnMut(String) + Send + 'static,
    ) -> Result<Microphone, CaptureError> {
        let device = cpal::default_host()
            .default_input_device()
            .ok_or_else(|| CaptureError("there is none".to_string()))?;
        let config = device.default_input_config().map_err(failed)?;
        let rate = config.sample_rate();
        let chunker = Chunker::new(rate, config.channels());
        let stream = match config.sample_format() {
            SampleFormat::F32 => stream::<f32>(&device, config.into(), chunker, sink, lost),
            SampleFormat::I16 => stream::<i16>(&device, config.into(), chunker, sink, lost),
            SampleFormat::U16 => stream::<u16>(&device, config.into(), chunker, sink, lost),
            SampleFormat::I32 => stream::<i32>(&device, config.into(), chunker, sink, lost),
            other => Err(CaptureError(format!("its samples are {other}"))),
        }?;
        stream.play().map_err(failed)?;
        Ok(Microphone {
            _stream: stream,
            rate,
        })
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }
}

fn stream<T>(
    device: &cpal::Device,
    config: StreamConfig,
    mut chunker: Chunker,
    mut sink: impl FnMut(Vec<f32>) + Send + 'static,
    mut lost: impl FnMut(String) + Send + 'static,
) -> Result<Stream, CaptureError>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &_| chunker.push(data, &mut sink),
            // An overrun or a changed default leaves the stream running.
            move |error: cpal::Error| {
                if !matches!(
                    error.kind(),
                    ErrorKind::Xrun | ErrorKind::DeviceChanged | ErrorKind::RealtimeDenied
                ) {
                    lost(error.to_string());
                }
            },
            None,
        )
        .map_err(failed)
}
