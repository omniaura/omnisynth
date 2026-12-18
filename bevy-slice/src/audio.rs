use crate::engine::{Controller, Engine};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

pub fn start(engine: Engine) -> Result<(cpal::Stream, String), String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or("No output device. Select one or use --offline-audio for explicit simulation.")?;
    let supported = device.default_output_config().map_err(|e| e.to_string())?;
    let format = supported.sample_format();
    let buffer = match supported.buffer_size() {
        cpal::SupportedBufferSize::Range { min, max } if *min <= 2048 && *max >= 2048 => {
            cpal::BufferSize::Fixed(2048)
        }
        _ => cpal::BufferSize::Default,
    };
    let mut config: cpal::StreamConfig = supported.into();
    config.buffer_size = buffer;
    if config.sample_rate != engine.sample_rate() {
        return Err(
            "Default audio device changed during startup; retry with the intended device selected"
                .into(),
        );
    }
    // Engine must use the device's actual sample rate; callers create it using rate().
    let channels = config.channels as usize;
    if channels == 0 {
        return Err("Audio output device reported 0 channels".into());
    }
    let label = format!("CPAL / {} Hz / {} channels", config.sample_rate, channels);
    let meter = engine.meter();
    let error = move |error| {
        meter
            .audio_errors
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        eprintln!("Audio backend reported: {error}");
    };
    let stream = match format {
        cpal::SampleFormat::F32 => build::<f32>(&device, &config, engine, channels, error),
        cpal::SampleFormat::I16 => build::<i16>(&device, &config, engine, channels, error),
        cpal::SampleFormat::U16 => build::<u16>(&device, &config, engine, channels, error),
        _ => return Err(format!("Unsupported output sample format: {format}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok((stream, label))
}

fn build<T: cpal::SizedSample + cpal::FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut engine: Engine,
    channels: usize,
    error: impl FnMut(cpal::StreamError) + Send + 'static,
) -> Result<cpal::Stream, cpal::BuildStreamError> {
    device.build_output_stream(
        config,
        move |data: &mut [T], _| {
            engine.commands();
            let mut sum = 0.;
            let mut peak: f32 = 0.;
            let mut count = 0;
            for frame in data.chunks_mut(channels) {
                let sample = engine.sample();
                sum += (sample as f64).powi(2);
                peak = peak.max(sample.abs());
                count += 1;
                for channel in frame {
                    *channel = T::from_sample(sample);
                }
            }
            engine.publish(sum, peak, count);
        },
        error,
        None,
    )
}

pub fn rate() -> Result<u32, String> {
    let sample_rate = cpal::default_host()
        .default_output_device()
        .ok_or("No output device")?
        .default_output_config()
        .map(|c| c.sample_rate())
        .map_err(|e| e.to_string())?;
    if sample_rate == 0 {
        return Err("Audio output device reported 0 Hz sample rate".into());
    }
    Ok(sample_rate)
}

pub fn render_wav(
    path: &std::path::Path,
    control: &Controller,
    engine: &mut Engine,
    seconds: u32,
) -> Result<(), String> {
    crate::bridge::reject_symlink_output_path(path).map_err(|e| e.to_string())?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    let mut nonce = [0_u8; 8];
    getrandom::fill(&mut nonce).map_err(|e| e.to_string())?;
    let hex: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
    let tmp_path = parent.join(format!(".omnisynth-wav.{}.{hex}.tmp", std::process::id()));
    let tmp_file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        control.send(crate::engine::Change::Transport(true))?;
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 48000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::new(std::io::BufWriter::new(tmp_file), spec)
            .map_err(|e| e.to_string())?;
        let mut buffer = [0.; 480];
        for _ in 0..seconds * 100 {
            engine.render(&mut buffer);
            for sample in buffer {
                writer
                    .write_sample((sample * i16::MAX as f32) as i16)
                    .map_err(|e| e.to_string())?;
            }
        }
        writer.finalize().map_err(|e| e.to_string())?;
        crate::bridge::reject_symlink_output_path(path).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp_path, path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
    }
    result
}
